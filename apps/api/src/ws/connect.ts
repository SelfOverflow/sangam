import { createHash } from "node:crypto";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { IdSchema, type Role, RoleSchema } from "@sangam/shared";
import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { JWT_TOKEN_PATTERN, verifyJwtToken } from "../auth";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";

const WS_SUBPROTOCOL = "sangam";
const CONN_TTL_SECONDS = 86_400;
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9+/=_-]{1,128}$/;
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const SECRET_QUERY_KEYS = new Set([
  "token",
  "accesstoken",
  "idtoken",
  "jwt",
  "auth",
  "authorization",
  "bearer",
  "invitetoken",
  "xapikey",
]);

export interface WsConnectEvent {
  requestContext?: { connectionId?: string };
  headers?: Record<string, string | undefined>;
  multiValueHeaders?: Record<string, string[] | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  multiValueQueryStringParameters?: Record<string, string[] | undefined>;
}

function hasSecretQueryParam(
  query?: Record<string, string | undefined>,
  multiQuery?: Record<string, string[] | undefined>,
): boolean {
  const hasSecret = (obj?: Record<string, unknown>) =>
    obj !== undefined &&
    Object.keys(obj).some((key) =>
      SECRET_QUERY_KEYS.has(key.trim().toLowerCase().replace(/[-_]/g, "")),
    );
  return hasSecret(query) || hasSecret(multiQuery);
}

function parseWsProtocols(
  headers?: Record<string, string | undefined>,
  multiHeaders?: Record<string, string[] | undefined>,
): { jwt: string; inviteToken: string | null } | null {
  let mvSingle: string | null = null;
  if (multiHeaders) {
    const mvEntries = Object.entries(multiHeaders).filter(
      ([key]) => key.toLowerCase() === "sec-websocket-protocol",
    );
    const mvValues: string[] = [];
    for (const [, values] of mvEntries) {
      if (!Array.isArray(values)) return null;
      for (const item of values) {
        if (typeof item !== "string") return null;
        mvValues.push(item);
      }
    }
    if (mvValues.length > 1) return null;
    if (mvValues.length === 1) mvSingle = mvValues[0] ?? null;
  }

  if (!headers) return null;
  const matches = Object.entries(headers).filter(
    ([key]) => key.toLowerCase() === "sec-websocket-protocol",
  );
  if (matches.length !== 1) return null;

  const raw = matches[0]?.[1];
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (mvSingle !== null && mvSingle !== raw) return null;
  if (/[\r\n\t]/.test(raw)) return null;

  const parts = raw.split(",").map((part) => part.replace(/^ +| +$/g, ""));
  if (parts.some((part) => part.length === 0)) return null;
  if (parts.length !== 2 && parts.length !== 3) return null;

  const [protocol, jwt, invitePart] = parts;
  if (protocol !== WS_SUBPROTOCOL || !jwt || !JWT_TOKEN_PATTERN.test(jwt)) {
    return null;
  }

  if (invitePart === undefined) return { jwt, inviteToken: null };
  if (!invitePart.startsWith("invite.")) return null;

  const inviteToken = invitePart.slice("invite.".length);
  if (!INVITE_TOKEN_PATTERN.test(inviteToken)) return null;
  return { jwt, inviteToken };
}

function isInviteConditionFailure(err: unknown): boolean {
  const reasons = (err as { CancellationReasons?: Array<{ Code?: string }> })
    ?.CancellationReasons;
  return reasons?.[2]?.Code === "ConditionalCheckFailed";
}

export async function handler(
  event: WsConnectEvent,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    if (
      hasSecretQueryParam(
        event.queryStringParameters,
        event.multiValueQueryStringParameters,
      )
    ) {
      return jsonResponse(401, { error: "Unauthorized" });
    }

    const connectionId = event.requestContext?.connectionId;
    if (
      typeof connectionId !== "string" ||
      !CONNECTION_ID_PATTERN.test(connectionId)
    ) {
      return jsonResponse(400, { error: "Bad Request" });
    }

    const channelIdParsed = IdSchema.safeParse(
      event.queryStringParameters?.channelId,
    );
    if (!channelIdParsed.success) {
      return jsonResponse(400, { error: "Bad Request" });
    }
    const channelId = channelIdParsed.data;

    const protocols = parseWsProtocols(event.headers, event.multiValueHeaders);
    if (!protocols) return jsonResponse(401, { error: "Unauthorized" });

    const { userId } = await verifyJwtToken(protocols.jwt);
    const channelKey = { PK: `CHAN#${channelId}`, SK: "META" };

    const metaResult = await ddb.send(
      new GetCommand({ TableName: TABLE_NAME, Key: channelKey }),
    );
    if (!metaResult.Item) return jsonResponse(404, { error: "Not Found" });
    if (metaResult.Item.channelId !== channelId) {
      throw new Error("Channel ID mismatch");
    }

    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    let role: Role;
    let joinViaInviteHash: string | null = null;

    if (metaResult.Item.creatorId === userId) {
      role = "HOST";
    } else {
      const memberResult = await ddb.send(
        new GetCommand({
          TableName: TABLE_NAME,
          Key: { PK: `CHAN#${channelId}`, SK: `MEMBER#${userId}` },
        }),
      );
      if (memberResult.Item) {
        role = RoleSchema.parse(memberResult.Item.role);
      } else if (protocols.inviteToken) {
        const tokenHash = createHash("sha256")
          .update(protocols.inviteToken)
          .digest("hex");
        const inviteResult = await ddb.send(
          new GetCommand({
            TableName: TABLE_NAME,
            Key: { PK: `INVITE#${tokenHash}`, SK: "META" },
          }),
        );
        const invite = inviteResult.Item;
        if (
          !invite ||
          invite.channelId !== channelId ||
          invite.isActive !== true ||
          !Number.isSafeInteger(invite.expiresAt) ||
          (invite.expiresAt as number) <= nowSec
        ) {
          return jsonResponse(403, { error: "Forbidden" });
        }
        role = "VIEWER";
        joinViaInviteHash = tokenHash;
      } else {
        return jsonResponse(403, { error: "Forbidden" });
      }
    }

    const expiresAt = nowSec + CONN_TTL_SECONDS;
    const transactItems = [
      {
        Put: {
          TableName: TABLE_NAME,
          Item: {
            PK: `CHAN#${channelId}`,
            SK: `CONN#${connectionId}`,
            userId,
            role,
            expiresAt,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      {
        Put: {
          TableName: TABLE_NAME,
          Item: {
            PK: `CONN#${connectionId}`,
            SK: "META",
            channelId,
            userId,
            role,
            expiresAt,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      ...(joinViaInviteHash
        ? [
            {
              ConditionCheck: {
                TableName: TABLE_NAME,
                Key: { PK: `INVITE#${joinViaInviteHash}`, SK: "META" },
                ConditionExpression:
                  "attribute_exists(PK) AND channelId = :channelId AND isActive = :active AND expiresAt > :now",
                ExpressionAttributeValues: {
                  ":channelId": channelId,
                  ":active": true,
                  ":now": nowSec,
                },
              },
            },
            {
              Put: {
                TableName: TABLE_NAME,
                Item: {
                  PK: `CHAN#${channelId}`,
                  SK: `MEMBER#${userId}`,
                  role: "VIEWER",
                  joinedAtMs: nowMs,
                },
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
          ]
        : []),
      {
        ConditionCheck: {
          TableName: TABLE_NAME,
          Key: channelKey,
          ConditionExpression: "attribute_exists(PK)",
        },
      },
    ];

    try {
      await ddb.send(
        new TransactWriteCommand({ TransactItems: transactItems }),
      );
    } catch (err) {
      if (err instanceof Error && err.name === "TransactionCanceledException") {
        return joinViaInviteHash && isInviteConditionFailure(err)
          ? jsonResponse(403, { error: "Forbidden" })
          : jsonResponse(409, { error: "Conflict" });
      }
      throw err;
    }

    return {
      statusCode: 200,
      headers: { "Sec-WebSocket-Protocol": WS_SUBPROTOCOL },
    };
  } catch (err) {
    return handleError(err, "$connect");
  }
}

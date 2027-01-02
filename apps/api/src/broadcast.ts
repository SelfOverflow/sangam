import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  type ChannelMeta,
  ChannelMetaSchema,
  IdSchema,
  type Role,
  RoleSchema,
} from "@sangam/shared";
import { ddb, TABLE_NAME } from "./db";
import { logger } from "./logger";

const MAX_BODY_BYTES = 4096;
const MAX_CONN_PAGES = 10;
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9+/=_-]{1,128}$/;
const STRICT_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export interface WsMessageContext {
  connectionId?: string;
  domainName?: string;
  stage?: string;
}

export interface WsMessageEvent {
  requestContext?: WsMessageContext;
  body?: string | null;
  isBase64Encoded?: boolean;
}

export type WsSessionResult =
  | {
      ok: true;
      connectionId: string;
      channelId: string;
      userId: string;
      role: Role;
      channel: ChannelMeta;
    }
  | { ok: false; statusCode: number; error: string };

export type WsBodyResult =
  { ok: true; data: unknown } | { ok: false; statusCode: 400 };

const HOST_PATTERN =
  /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
const STAGE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function getManagementEndpoint(ctx?: WsMessageContext): string {
  const override = process.env.WS_MANAGEMENT_ENDPOINT?.trim();
  if (override) {
    const parsed = new URL(override);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error("Invalid WS_MANAGEMENT_ENDPOINT");
    }
    return override;
  }
  if (
    !ctx?.domainName ||
    !ctx?.stage ||
    !HOST_PATTERN.test(ctx.domainName) ||
    !STAGE_PATTERN.test(ctx.stage)
  ) {
    throw new Error("Missing or invalid WebSocket management endpoint");
  }
  return `https://${ctx.domainName}/${ctx.stage}`;
}

function isGoneError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
  return err.name === "GoneException" || status === 410;
}

function isPureTransactionConflict(err: unknown): boolean {
  if (!(err instanceof Error) || err.name !== "TransactionCanceledException") {
    return false;
  }
  const reasons = (
    err as { CancellationReasons?: Array<{ Code?: string } | null> }
  ).CancellationReasons;
  const nonNone = reasons?.filter((r) => r?.Code !== "None");
  return Boolean(
    nonNone &&
    nonNone.length > 0 &&
    nonNone.every((r) => r?.Code === "TransactionConflict"),
  );
}

async function deleteStaleConnection(
  channelId: string,
  connectionId: string,
): Promise<void> {
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Delete: {
              TableName: TABLE_NAME,
              Key: { PK: `CHAN#${channelId}`, SK: `CONN#${connectionId}` },
            },
          },
          {
            Delete: {
              TableName: TABLE_NAME,
              Key: { PK: `CONN#${connectionId}`, SK: "META" },
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (!isPureTransactionConflict(err)) throw err;
  }
}

export async function sendToConnection(
  endpoint: string,
  connectionId: string,
  payload: unknown,
  channelId?: string,
): Promise<boolean> {
  const client = new ApiGatewayManagementApiClient({ endpoint });
  try {
    await client.send(
      new PostToConnectionCommand({
        ConnectionId: connectionId,
        Data: Buffer.from(JSON.stringify(payload), "utf8"),
      }),
    );
    return true;
  } catch (err) {
    if (isGoneError(err)) {
      if (channelId) await deleteStaleConnection(channelId, connectionId);
      return false;
    }
    const errorName = err instanceof Error ? err.name : "UnknownError";
    logger.error({ route: "ws:post", errorName }, "failed to post to socket");
    return false;
  }
}

export async function broadcastToChannel(
  endpoint: string,
  channelId: string,
  payload: unknown,
): Promise<{ sent: number; cleaned: number }> {
  const connectionIds: string[] = [];
  const seenKeys = new Set<string>();
  let lastKey: Record<string, unknown> | undefined;
  let pages = 0;

  do {
    if (pages >= MAX_CONN_PAGES) {
      throw new Error("Connection pagination limit exceeded");
    }
    pages += 1;
    const result = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": `CHAN#${channelId}`,
          ":prefix": "CONN#",
        },
        ExclusiveStartKey: lastKey,
      }),
    );
    for (const item of result.Items ?? []) {
      const sk = item.SK;
      if (typeof sk === "string" && sk.startsWith("CONN#")) {
        const id = sk.slice("CONN#".length);
        if (CONNECTION_ID_PATTERN.test(id)) connectionIds.push(id);
      }
    }
    lastKey = result.LastEvaluatedKey;
    if (lastKey) {
      const cursor = JSON.stringify(lastKey);
      if (seenKeys.has(cursor)) {
        throw new Error("Connection pagination cursor repeated");
      }
      seenKeys.add(cursor);
    }
  } while (lastKey);

  const client = new ApiGatewayManagementApiClient({ endpoint });
  const data = Buffer.from(JSON.stringify(payload), "utf8");
  let sent = 0;
  let cleaned = 0;

  await Promise.allSettled(
    connectionIds.map(async (connectionId) => {
      try {
        await client.send(
          new PostToConnectionCommand({
            ConnectionId: connectionId,
            Data: data,
          }),
        );
        sent += 1;
      } catch (err) {
        if (isGoneError(err)) {
          await deleteStaleConnection(channelId, connectionId);
          cleaned += 1;
          return;
        }
        const errorName = err instanceof Error ? err.name : "UnknownError";
        logger.error(
          { route: "ws:broadcast", errorName },
          "failed to post to socket",
        );
      }
    }),
  );

  return { sent, cleaned };
}

export function parseWsBody(event: WsMessageEvent): WsBodyResult {
  if (
    event.body !== undefined &&
    event.body !== null &&
    typeof event.body !== "string"
  ) {
    return { ok: false, statusCode: 400 };
  }

  const raw = event.body ?? "";
  const maxRawBytes = event.isBase64Encoded
    ? Math.ceil((MAX_BODY_BYTES * 4) / 3) + 4
    : MAX_BODY_BYTES;
  if (Buffer.byteLength(raw, "utf8") > maxRawBytes) {
    return { ok: false, statusCode: 400 };
  }

  let bodyText: string;
  if (event.isBase64Encoded) {
    if (!STRICT_BASE64_PATTERN.test(raw)) return { ok: false, statusCode: 400 };
    const decoded = Buffer.from(raw, "base64");
    if (decoded.byteLength > MAX_BODY_BYTES) {
      return { ok: false, statusCode: 400 };
    }
    try {
      bodyText = utf8Decoder.decode(decoded);
    } catch {
      return { ok: false, statusCode: 400 };
    }
  } else {
    bodyText = raw;
  }

  try {
    return { ok: true, data: JSON.parse(bodyText) };
  } catch {
    return { ok: false, statusCode: 400 };
  }
}

export async function loadWsSession(
  event: WsMessageEvent,
): Promise<WsSessionResult> {
  const connectionId = event.requestContext?.connectionId;
  if (
    typeof connectionId !== "string" ||
    !CONNECTION_ID_PATTERN.test(connectionId)
  ) {
    return { ok: false, statusCode: 400, error: "Bad Request" };
  }

  const connResult = await ddb.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { PK: `CONN#${connectionId}`, SK: "META" },
    }),
  );
  if (!connResult.Item) {
    return { ok: false, statusCode: 401, error: "Unauthorized" };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    !Number.isSafeInteger(connResult.Item.expiresAt) ||
    (connResult.Item.expiresAt as number) <= nowSec
  ) {
    return { ok: false, statusCode: 401, error: "Unauthorized" };
  }

  const channelIdParsed = IdSchema.safeParse(connResult.Item.channelId);
  const userIdParsed = IdSchema.safeParse(connResult.Item.userId);
  const roleParsed = RoleSchema.safeParse(connResult.Item.role);
  if (
    !channelIdParsed.success ||
    !userIdParsed.success ||
    !roleParsed.success
  ) {
    return { ok: false, statusCode: 500, error: "Internal Server Error" };
  }

  const channelResult = await ddb.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { PK: `CHAN#${channelIdParsed.data}`, SK: "META" },
    }),
  );
  if (!channelResult.Item) {
    return { ok: false, statusCode: 404, error: "Not Found" };
  }

  const channelParsed = ChannelMetaSchema.safeParse({
    channelId: channelResult.Item.channelId,
    creatorId: channelResult.Item.creatorId,
    title: channelResult.Item.title,
    hostOnly: channelResult.Item.hostOnly,
    permanentChat: channelResult.Item.permanentChat,
    videoId: channelResult.Item.videoId,
    state: channelResult.Item.state,
    positionSec: channelResult.Item.positionSec,
    updatedAtMs: channelResult.Item.updatedAtMs,
  });
  if (
    !channelParsed.success ||
    channelParsed.data.channelId !== channelIdParsed.data ||
    (channelParsed.data.state === "PLAYING" &&
      channelParsed.data.videoId === null)
  ) {
    return { ok: false, statusCode: 500, error: "Internal Server Error" };
  }

  return {
    ok: true,
    connectionId,
    channelId: channelIdParsed.data,
    userId: userIdParsed.data,
    role: roleParsed.data,
    channel: channelParsed.data,
  };
}

import { createHash, randomBytes } from "node:crypto";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { CreateInviteResponseSchema, IdSchema } from "@sangam/shared";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { verifyRequestAuth } from "../auth";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";

const INVITE_TTL_SECONDS = 604_800;
const HASH_PATTERN = /^[0-9a-f]{64}$/i;

export async function handler(
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const { userId } = await verifyRequestAuth(event);

    const idParsed = IdSchema.safeParse(event.pathParameters?.id);
    if (!idParsed.success) {
      return jsonResponse(400, { error: "Bad Request" });
    }
    const channelId = idParsed.data;
    const channelKey = { PK: `CHAN#${channelId}`, SK: "META" };

    const channelResult = await ddb.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: channelKey,
      }),
    );
    if (!channelResult.Item) {
      return jsonResponse(404, { error: "Not Found" });
    }
    if (channelResult.Item.creatorId !== userId) {
      return jsonResponse(403, { error: "Forbidden" });
    }

    const rawPrevHash = channelResult.Item.activeInviteHash;
    const hasPrevHash = rawPrevHash !== undefined;
    if (
      hasPrevHash &&
      (typeof rawPrevHash !== "string" || !HASH_PATTERN.test(rawPrevHash))
    ) {
      throw new Error("Invalid activeInviteHash");
    }
    const prevHash = hasPrevHash ? (rawPrevHash as string).toLowerCase() : null;

    let revokePrev = false;
    if (prevHash) {
      const prevInvite = await ddb.send(
        new GetCommand({
          TableName: TABLE_NAME,
          Key: { PK: `INVITE#${prevHash}`, SK: "META" },
        }),
      );
      revokePrev = prevInvite.Item?.channelId === channelId;
    }

    const inviteToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(inviteToken).digest("hex");
    const expiresAt = Math.floor(Date.now() / 1000) + INVITE_TTL_SECONDS;

    const transactItems = [
      {
        Put: {
          TableName: TABLE_NAME,
          Item: {
            PK: `INVITE#${tokenHash}`,
            SK: "META",
            channelId,
            isActive: true,
            expiresAt,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      {
        Update: {
          TableName: TABLE_NAME,
          Key: channelKey,
          UpdateExpression: "SET activeInviteHash = :newHash",
          ConditionExpression: hasPrevHash
            ? "attribute_exists(PK) AND creatorId = :userId AND activeInviteHash = :prevHash"
            : "attribute_exists(PK) AND creatorId = :userId AND attribute_not_exists(activeInviteHash)",
          ExpressionAttributeValues: hasPrevHash
            ? {
                ":newHash": tokenHash,
                ":userId": userId,
                ":prevHash": rawPrevHash,
              }
            : { ":newHash": tokenHash, ":userId": userId },
        },
      },
      ...(revokePrev && prevHash && prevHash !== tokenHash
        ? [
            {
              Update: {
                TableName: TABLE_NAME,
                Key: { PK: `INVITE#${prevHash}`, SK: "META" },
                UpdateExpression: "SET isActive = :inactive",
                ConditionExpression:
                  "attribute_exists(PK) AND channelId = :channelId",
                ExpressionAttributeValues: {
                  ":inactive": false,
                  ":channelId": channelId,
                },
              },
            },
          ]
        : []),
    ];

    try {
      await ddb.send(
        new TransactWriteCommand({ TransactItems: transactItems }),
      );
    } catch (err) {
      if (err instanceof Error && err.name === "TransactionCanceledException") {
        return jsonResponse(409, { error: "Conflict" });
      }
      throw err;
    }

    const response = CreateInviteResponseSchema.parse({
      inviteToken,
      expiresAt,
    });
    return jsonResponse(201, response);
  } catch (err) {
    return handleError(err, "POST /channels/:id/invites");
  }
}

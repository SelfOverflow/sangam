import {
  BatchWriteCommand,
  DeleteCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { computeQueuePosition, SyncMessageSchema } from "@sangam/shared";
import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import {
  broadcastToChannel,
  getManagementEndpoint,
  loadWsSession,
  parseWsBody,
  sendToConnection,
  type WsMessageEvent,
} from "../broadcast";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";
import { checkRateLimit } from "../rateLimit";

const MAX_QUEUE_PAGES = 10;
const BATCH_DELETE_SIZE = 25;
const MAX_BATCH_RETRIES = 3;

function isConditionalFailure(err: unknown): boolean {
  return err instanceof Error && err.name === "ConditionalCheckFailedException";
}

async function clearQueue(channelId: string): Promise<void> {
  const keys: Array<{ PK: string; SK: string }> = [];
  const seenKeys = new Set<string>();
  let lastKey: Record<string, unknown> | undefined;
  let pages = 0;

  do {
    if (pages >= MAX_QUEUE_PAGES) {
      throw new Error("Queue pagination limit exceeded");
    }
    pages += 1;
    const result = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": `CHAN#${channelId}`,
          ":prefix": "QUEUE#",
        },
        ExclusiveStartKey: lastKey,
      }),
    );
    for (const item of result.Items ?? []) {
      if (typeof item.PK === "string" && typeof item.SK === "string") {
        keys.push({ PK: item.PK, SK: item.SK });
      }
    }
    lastKey = result.LastEvaluatedKey;
    if (lastKey) {
      const cursor = JSON.stringify(lastKey);
      if (seenKeys.has(cursor)) {
        throw new Error("Queue pagination cursor repeated");
      }
      seenKeys.add(cursor);
    }
  } while (lastKey);

  for (let i = 0; i < keys.length; i += BATCH_DELETE_SIZE) {
    let pending = keys
      .slice(i, i + BATCH_DELETE_SIZE)
      .map((Key) => ({ DeleteRequest: { Key } }));
    for (let attempt = 0; pending.length > 0; attempt += 1) {
      if (attempt >= MAX_BATCH_RETRIES) {
        throw new Error("Batch queue clear failed with unprocessed items");
      }
      const res = await ddb.send(
        new BatchWriteCommand({ RequestItems: { [TABLE_NAME]: pending } }),
      );
      pending = (res.UnprocessedItems?.[TABLE_NAME] ?? []) as typeof pending;
    }
  }
}

export async function handler(
  event: WsMessageEvent,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const session = await loadWsSession(event);
    if (!session.ok) {
      return jsonResponse(session.statusCode, { error: session.error });
    }

    const endpoint = getManagementEndpoint(event.requestContext);
    const { connectionId, channelId, userId, role, channel } = session;
    const reject = async (statusCode: number, error: string) => {
      await sendToConnection(endpoint, connectionId, { error }, channelId);
      return jsonResponse(statusCode, { error });
    };

    if (channel.hostOnly && role !== "HOST" && role !== "MOD") {
      return reject(403, "Forbidden");
    }

    const bodyResult = parseWsBody(event);
    if (!bodyResult.ok) return reject(400, "Bad Request");

    const parsed = SyncMessageSchema.safeParse(bodyResult.data);
    if (!parsed.success) return reject(400, "Bad Request");
    const msg = parsed.data;

    if (!(await checkRateLimit(userId, "sync"))) {
      return reject(429, "Too Many Requests");
    }

    const nowMs = Date.now();
    const channelKey = { PK: `CHAN#${channelId}`, SK: "META" };
    let computedPosition: number | undefined;

    switch (msg.action) {
      case "PLAY": {
        if (channel.videoId === null) return reject(400, "Bad Request");
        try {
          await ddb.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: channelKey,
              UpdateExpression:
                "SET #state = :state, positionSec = :pos, updatedAtMs = :now",
              ConditionExpression:
                "attribute_exists(PK) AND attribute_type(videoId, :strType)",
              ExpressionAttributeNames: { "#state": "state" },
              ExpressionAttributeValues: {
                ":state": "PLAYING",
                ":pos": msg.positionSec,
                ":now": nowMs,
                ":strType": "S",
              },
            }),
          );
        } catch (err) {
          if (isConditionalFailure(err)) return reject(409, "Conflict");
          throw err;
        }
        break;
      }
      case "PAUSE": {
        if (channel.videoId === null) return reject(400, "Bad Request");
        try {
          await ddb.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: channelKey,
              UpdateExpression:
                "SET #state = :state, positionSec = :pos, updatedAtMs = :now",
              ConditionExpression:
                "attribute_exists(PK) AND attribute_type(videoId, :strType)",
              ExpressionAttributeNames: { "#state": "state" },
              ExpressionAttributeValues: {
                ":state": "PAUSED",
                ":pos": msg.positionSec,
                ":now": nowMs,
                ":strType": "S",
              },
            }),
          );
        } catch (err) {
          if (isConditionalFailure(err)) return reject(409, "Conflict");
          throw err;
        }
        break;
      }
      case "SEEK": {
        if (channel.videoId === null) return reject(400, "Bad Request");
        try {
          await ddb.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: channelKey,
              UpdateExpression: "SET positionSec = :pos, updatedAtMs = :now",
              ConditionExpression:
                "attribute_exists(PK) AND attribute_type(videoId, :strType)",
              ExpressionAttributeValues: {
                ":pos": msg.seekSec,
                ":now": nowMs,
                ":strType": "S",
              },
            }),
          );
        } catch (err) {
          if (isConditionalFailure(err)) return reject(409, "Conflict");
          throw err;
        }
        break;
      }
      case "QUEUE_ADD": {
        try {
          computedPosition = computeQueuePosition(
            msg.prevPosition,
            msg.nextPosition,
          );
        } catch {
          return reject(400, "Bad Request");
        }
        try {
          await ddb.send(
            new PutCommand({
              TableName: TABLE_NAME,
              Item: {
                PK: `CHAN#${channelId}`,
                SK: `QUEUE#${msg.videoId}`,
                videoId: msg.videoId,
                title: msg.title,
                position: computedPosition,
                addedBy: userId,
              },
              ConditionExpression: "attribute_not_exists(SK)",
            }),
          );
        } catch (err) {
          if (isConditionalFailure(err)) return reject(409, "Conflict");
          throw err;
        }
        break;
      }
      case "QUEUE_REMOVE": {
        try {
          await ddb.send(
            new DeleteCommand({
              TableName: TABLE_NAME,
              Key: { PK: `CHAN#${channelId}`, SK: `QUEUE#${msg.videoId}` },
              ConditionExpression: "attribute_exists(SK) AND #pos = :pos",
              ExpressionAttributeNames: { "#pos": "position" },
              ExpressionAttributeValues: { ":pos": msg.position },
            }),
          );
        } catch (err) {
          if (isConditionalFailure(err)) return reject(404, "Not Found");
          throw err;
        }
        break;
      }
      case "QUEUE_REORDER": {
        if (
          msg.prevPosition === msg.fromPosition ||
          msg.nextPosition === msg.fromPosition
        ) {
          return reject(400, "Bad Request");
        }
        try {
          computedPosition = computeQueuePosition(
            msg.prevPosition,
            msg.nextPosition,
          );
        } catch {
          return reject(400, "Bad Request");
        }
        try {
          await ddb.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: { PK: `CHAN#${channelId}`, SK: `QUEUE#${msg.videoId}` },
              UpdateExpression: "SET #pos = :newPos",
              ConditionExpression: "attribute_exists(SK) AND #pos = :fromPos",
              ExpressionAttributeNames: { "#pos": "position" },
              ExpressionAttributeValues: {
                ":newPos": computedPosition,
                ":fromPos": msg.fromPosition,
              },
            }),
          );
        } catch (err) {
          if (isConditionalFailure(err)) return reject(409, "Conflict");
          throw err;
        }
        break;
      }
      case "QUEUE_CLEAR": {
        await clearQueue(channelId);
        break;
      }
    }

    await broadcastToChannel(endpoint, channelId, {
      ...msg,
      senderId: userId,
      updatedAtMs: nowMs,
      ...(computedPosition !== undefined ? { position: computedPosition } : {}),
    });

    return jsonResponse(200, { ok: true });
  } catch (err) {
    return handleError(err, "ws:sync");
  }
}

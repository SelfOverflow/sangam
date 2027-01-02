import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  ChannelMetaSchema,
  ChannelStateResponseSchema,
  computePlaybackPosition,
  IdSchema,
  QueueItemSchema,
} from "@sangam/shared";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { verifyRequestAuth } from "../auth";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";

const MAX_QUEUE_PAGES = 10;

function toChannelMeta(
  item: Record<string, unknown>,
  expectedChannelId: string,
) {
  const channel = ChannelMetaSchema.parse({
    channelId: item.channelId,
    creatorId: item.creatorId,
    title: item.title,
    hostOnly: item.hostOnly,
    permanentChat: item.permanentChat,
    videoId: item.videoId,
    state: item.state,
    positionSec: item.positionSec,
    updatedAtMs: item.updatedAtMs,
  });
  if (channel.channelId !== expectedChannelId) {
    throw new Error("Channel ID mismatch");
  }
  if (channel.state === "PLAYING" && channel.videoId === null) {
    throw new Error("Invalid channel state");
  }
  return channel;
}

function toQueueItem(item: Record<string, unknown>) {
  return QueueItemSchema.parse({
    videoId: item.videoId,
    title: item.title,
    position: item.position,
    addedBy: item.addedBy,
  });
}

export async function handler(
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const { userId } = await verifyRequestAuth(event);

    const idParsed = IdSchema.safeParse(event.pathParameters?.id);
    if (!idParsed.success) {
      return jsonResponse(400, { error: "Bad Request" });
    }
    const pk = `CHAN#${idParsed.data}`;

    const metaResult = await ddb.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: { PK: pk, SK: "META" },
      }),
    );
    if (!metaResult.Item) {
      return jsonResponse(404, { error: "Not Found" });
    }

    if (metaResult.Item.creatorId !== userId) {
      const memberResult = await ddb.send(
        new GetCommand({
          TableName: TABLE_NAME,
          Key: { PK: pk, SK: `MEMBER#${userId}` },
        }),
      );
      if (!memberResult.Item) {
        return jsonResponse(404, { error: "Not Found" });
      }
    }

    const channel = toChannelMeta(metaResult.Item, idParsed.data);
    const items: Record<string, unknown>[] = [];
    const seenKeys = new Set<string>();
    let lastKey: Record<string, unknown> | undefined;
    let pages = 0;
    do {
      if (pages >= MAX_QUEUE_PAGES) {
        throw new Error("Queue pagination limit exceeded");
      }
      pages += 1;
      const queueResult = await ddb.send(
        new QueryCommand({
          TableName: TABLE_NAME,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
          ExpressionAttributeValues: {
            ":pk": pk,
            ":prefix": "QUEUE#",
          },
          ExclusiveStartKey: lastKey,
        }),
      );
      if (queueResult.Items) items.push(...queueResult.Items);
      lastKey = queueResult.LastEvaluatedKey;
      if (lastKey) {
        const cursor = JSON.stringify(lastKey);
        if (seenKeys.has(cursor)) {
          throw new Error("Queue pagination cursor repeated");
        }
        seenKeys.add(cursor);
      }
    } while (lastKey);

    const queue = items
      .map(toQueueItem)
      .sort((a, b) => a.position - b.position);

    const currentPosition = computePlaybackPosition({
      state: channel.state,
      positionSec: channel.positionSec,
      updatedAtMs: channel.updatedAtMs,
      serverNowMs: Date.now(),
    });

    const response = ChannelStateResponseSchema.parse({
      channel,
      queue,
      currentPosition,
    });

    return jsonResponse(200, response);
  } catch (err) {
    return handleError(err, "GET /channels/:id/state");
  }
}

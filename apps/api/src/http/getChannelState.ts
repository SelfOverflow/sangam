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

function toChannelMeta(item: Record<string, unknown>) {
  return ChannelMetaSchema.parse({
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
    await verifyRequestAuth(event);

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

    const channel = toChannelMeta(metaResult.Item);
    const queueResult = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": pk,
          ":prefix": "QUEUE#",
        },
      }),
    );

    const queue = (queueResult.Items ?? [])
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

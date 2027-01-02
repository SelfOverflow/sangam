import { randomUUID } from "node:crypto";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { type ChannelMeta, CreateChannelRequestSchema } from "@sangam/shared";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { verifyRequestAuth } from "../auth";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";

export async function handler(
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const { userId } = await verifyRequestAuth(event);

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(event.body ?? "");
    } catch {
      return jsonResponse(400, { error: "Bad Request" });
    }

    const parsed = CreateChannelRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(400, { error: "Bad Request" });
    }

    const channelId = randomUUID();
    const channel: ChannelMeta = {
      channelId,
      creatorId: userId,
      title: parsed.data.title,
      hostOnly: parsed.data.hostOnly,
      permanentChat: parsed.data.permanentChat,
      videoId: null,
      state: "PAUSED",
      positionSec: 0,
      updatedAtMs: Date.now(),
    };

    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `CHAN#${channelId}`,
          SK: "META",
          ...channel,
        },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );

    return jsonResponse(201, channel);
  } catch (err) {
    return handleError(err, "POST /channels");
  }
}

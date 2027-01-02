import { randomUUID } from "node:crypto";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { ChatMessageEventSchema, ChatMessageInputSchema } from "@sangam/shared";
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

const CHAT_TTL_SECONDS = 2_592_000;

export async function handler(
  event: WsMessageEvent,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const session = await loadWsSession(event);
    if (!session.ok) {
      return jsonResponse(session.statusCode, { error: session.error });
    }

    const endpoint = getManagementEndpoint(event.requestContext);
    const { connectionId, channelId, userId, channel } = session;
    const reject = async (statusCode: number, error: string) => {
      await sendToConnection(endpoint, connectionId, { error }, channelId);
      return jsonResponse(statusCode, { error });
    };

    const bodyResult = parseWsBody(event);
    if (!bodyResult.ok) return reject(400, "Bad Request");

    const parsed = ChatMessageInputSchema.safeParse(bodyResult.data);
    if (!parsed.success) return reject(400, "Bad Request");

    if (!(await checkRateLimit(userId, "chat"))) {
      return reject(429, "Too Many Requests");
    }

    const nowMs = Date.now();
    const msgId = randomUUID();
    const chatEvent = ChatMessageEventSchema.parse({
      msgId,
      senderId: userId,
      username: userId.slice(0, 8),
      avatarUrl: null,
      text: parsed.data.text,
      createdAtMs: nowMs,
    });

    const item: Record<string, unknown> = {
      PK: `CHAN#${channelId}`,
      SK: `MSG#${String(nowMs).padStart(15, "0")}#${msgId}`,
      ...chatEvent,
    };
    if (!channel.permanentChat) {
      item.expiresAt = Math.floor(nowMs / 1000) + CHAT_TTL_SECONDS;
    }

    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: item,
        ConditionExpression: "attribute_not_exists(SK)",
      }),
    );

    await broadcastToChannel(endpoint, channelId, {
      action: "MESSAGE",
      ...chatEvent,
    });

    return jsonResponse(200, { ok: true });
  } catch (err) {
    return handleError(err, "ws:chat");
  }
}

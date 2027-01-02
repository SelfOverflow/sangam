import { randomUUID } from "node:crypto";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { type ChannelMeta, CreateChannelRequestSchema } from "@sangam/shared";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { verifyRequestAuth } from "../auth";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";

const MAX_BODY_BYTES = 4096;
const STRICT_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export async function handler(
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const { userId } = await verifyRequestAuth(event);

    if (
      event.body !== undefined &&
      event.body !== null &&
      typeof event.body !== "string"
    ) {
      return jsonResponse(400, { error: "Bad Request" });
    }

    const raw = event.body ?? "";
    const maxRawBytes = event.isBase64Encoded
      ? Math.ceil((MAX_BODY_BYTES * 4) / 3) + 4
      : MAX_BODY_BYTES;
    if (Buffer.byteLength(raw, "utf8") > maxRawBytes) {
      return jsonResponse(413, { error: "Payload Too Large" });
    }

    let bodyText: string;
    if (event.isBase64Encoded) {
      if (!STRICT_BASE64_PATTERN.test(raw)) {
        return jsonResponse(400, { error: "Bad Request" });
      }
      const decodedBytes = Buffer.from(raw, "base64");
      if (decodedBytes.byteLength > MAX_BODY_BYTES) {
        return jsonResponse(413, { error: "Payload Too Large" });
      }
      try {
        bodyText = utf8Decoder.decode(decodedBytes);
      } catch {
        return jsonResponse(400, { error: "Bad Request" });
      }
    } else {
      bodyText = raw;
    }

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(bodyText);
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

import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { IdSchema } from "@sangam/shared";
import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";

const CONNECTION_ID_PATTERN = /^[A-Za-z0-9+/=_-]{1,128}$/;

export interface WsDisconnectEvent {
  requestContext?: { connectionId?: string };
}

export async function handler(
  event: WsDisconnectEvent,
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const connectionId = event.requestContext?.connectionId;
    if (
      typeof connectionId !== "string" ||
      !CONNECTION_ID_PATTERN.test(connectionId)
    ) {
      return jsonResponse(400, { error: "Bad Request" });
    }

    const lookupKey = { PK: `CONN#${connectionId}`, SK: "META" };
    const lookupResult = await ddb.send(
      new GetCommand({ TableName: TABLE_NAME, Key: lookupKey }),
    );
    if (!lookupResult.Item) {
      return jsonResponse(200, { disconnected: true });
    }

    const channelIdParsed = IdSchema.safeParse(lookupResult.Item.channelId);
    if (!channelIdParsed.success) {
      throw new Error("Invalid channelId in connection lookup");
    }

    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: TABLE_NAME,
                Key: lookupKey,
              },
            },
            {
              Delete: {
                TableName: TABLE_NAME,
                Key: {
                  PK: `CHAN#${channelIdParsed.data}`,
                  SK: `CONN#${connectionId}`,
                },
              },
            },
          ],
        }),
      );
    } catch (err) {
      if (err instanceof Error && err.name === "TransactionCanceledException") {
        const reasons = (
          err as { CancellationReasons?: Array<{ Code?: string }> }
        ).CancellationReasons;
        const nonNone = reasons?.filter((r) => r.Code && r.Code !== "None");
        if (
          nonNone &&
          nonNone.length > 0 &&
          nonNone.every((r) => r.Code === "TransactionConflict")
        ) {
          return jsonResponse(200, { disconnected: true });
        }
      }
      throw err;
    }

    return jsonResponse(200, { disconnected: true });
  } catch (err) {
    return handleError(err, "$disconnect");
  }
}

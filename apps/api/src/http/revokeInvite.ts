import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { IdSchema, InviteParamsSchema } from "@sangam/shared";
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

    const parsed = InviteParamsSchema.safeParse({
      hash: event.pathParameters?.hash,
    });
    if (!parsed.success) {
      return jsonResponse(400, { error: "Bad Request" });
    }
    const hash = parsed.data.hash.toLowerCase();
    const inviteKey = { PK: `INVITE#${hash}`, SK: "META" };

    const inviteResult = await ddb.send(
      new GetCommand({ TableName: TABLE_NAME, Key: inviteKey }),
    );
    const channelIdParsed = IdSchema.safeParse(inviteResult.Item?.channelId);
    if (!channelIdParsed.success) {
      return jsonResponse(404, { error: "Not Found" });
    }
    const channelId = channelIdParsed.data;

    const channelResult = await ddb.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: { PK: `CHAN#${channelId}`, SK: "META" },
      }),
    );
    if (!channelResult.Item) {
      return jsonResponse(404, { error: "Not Found" });
    }
    if (channelResult.Item.creatorId !== userId) {
      return jsonResponse(403, { error: "Forbidden" });
    }

    try {
      await ddb.send(
        new UpdateCommand({
          TableName: TABLE_NAME,
          Key: inviteKey,
          UpdateExpression: "SET isActive = :inactive",
          ConditionExpression:
            "attribute_exists(PK) AND channelId = :channelId",
          ExpressionAttributeValues: {
            ":inactive": false,
            ":channelId": channelId,
          },
        }),
      );
    } catch (err) {
      if (
        err instanceof Error &&
        err.name === "ConditionalCheckFailedException"
      ) {
        return jsonResponse(404, { error: "Not Found" });
      }
      throw err;
    }

    return jsonResponse(200, { revoked: true });
  } catch (err) {
    return handleError(err, "DELETE /invites/:hash");
  }
}

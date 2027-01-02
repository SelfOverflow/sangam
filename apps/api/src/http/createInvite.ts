import { createHash, randomBytes } from "node:crypto";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { CreateInviteResponseSchema, IdSchema } from "@sangam/shared";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { verifyRequestAuth } from "../auth";
import { ddb, handleError, jsonResponse, TABLE_NAME } from "../db";

const INVITE_TTL_SECONDS = 604_800;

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

    const inviteToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(inviteToken).digest("hex");
    const expiresAt = Math.floor(Date.now() / 1000) + INVITE_TTL_SECONDS;

    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `INVITE#${tokenHash}`,
          SK: "META",
          channelId,
          isActive: true,
          expiresAt,
        },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );

    const response = CreateInviteResponseSchema.parse({
      inviteToken,
      expiresAt,
    });
    return jsonResponse(201, response);
  } catch (err) {
    return handleError(err, "POST /channels/:id/invites");
  }
}

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { AuthError } from "./auth";
import { logger } from "./logger";

export const TABLE_NAME = process.env.TABLE_NAME ?? "SangamTable";

const endpoint = process.env.DYNAMODB_ENDPOINT?.trim();

export const ddb = DynamoDBDocumentClient.from(
  new DynamoDBClient(endpoint ? { endpoint } : {}),
);

export function jsonResponse(
  statusCode: number,
  body: unknown,
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: {
      "content-type": "application/json",
      "x-content-type-options": "nosniff",
    },
    body: JSON.stringify(body),
  };
}

export function handleError(
  err: unknown,
  route: string,
): APIGatewayProxyStructuredResultV2 {
  if (err instanceof AuthError) {
    return jsonResponse(401, { error: "Unauthorized" });
  }
  const errorName = err instanceof Error ? err.name : "UnknownError";
  logger.error({ route, errorName }, "request failed");
  return jsonResponse(500, { error: "Internal Server Error" });
}

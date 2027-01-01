import type { HealthResponse } from "@sangam/shared";
import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { logger } from "../logger";

export async function handler(): Promise<APIGatewayProxyStructuredResultV2> {
  logger.debug({ route: "GET /health" }, "health check");
  const body: HealthResponse = { status: "ok" };
  return {
    statusCode: 200,
    headers: {
      "content-type": "application/json",
      "x-content-type-options": "nosniff",
    },
    body: JSON.stringify(body),
  };
}

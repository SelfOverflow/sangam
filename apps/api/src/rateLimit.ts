import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { IdSchema } from "@sangam/shared";
import { ddb, TABLE_NAME } from "./db";

export type RateLimitScope = "chat" | "sync";

export const RATE_LIMITS: Record<
  RateLimitScope,
  { limit: number; windowSec: number }
> = {
  chat: { limit: 5, windowSec: 10 },
  sync: { limit: 10, windowSec: 10 },
};

export async function checkRateLimit(
  userId: string,
  scope: RateLimitScope,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!IdSchema.safeParse(userId).success) {
    throw new RangeError("Invalid userId");
  }
  if (!Number.isSafeInteger(nowSec) || nowSec < 0) {
    throw new RangeError("Invalid nowSec");
  }
  const { limit, windowSec } = RATE_LIMITS[scope];
  const windowStart = Math.floor(nowSec / windowSec) * windowSec;
  const expiresAt = windowStart + windowSec;

  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: {
          PK: `RATE#${userId}`,
          SK: `${scope}#${windowStart}`,
        },
        UpdateExpression:
          "ADD #count :one SET expiresAt = if_not_exists(expiresAt, :exp)",
        ConditionExpression: "attribute_not_exists(#count) OR #count < :limit",
        ExpressionAttributeNames: { "#count": "count" },
        ExpressionAttributeValues: {
          ":one": 1,
          ":exp": expiresAt,
          ":limit": limit,
        },
      }),
    );
    return true;
  } catch (err) {
    if (
      err instanceof Error &&
      err.name === "ConditionalCheckFailedException"
    ) {
      return false;
    }
    throw err;
  }
}

import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { checkRateLimit, RATE_LIMITS } from "./rateLimit";

const ddbMock = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  ddbMock.reset();
});

describe("checkRateLimit", () => {
  it("allows 5 chat calls in one 10s window and rejects the 6th", async () => {
    const condFail = Object.assign(new Error("limit"), {
      name: "ConditionalCheckFailedException",
    });
    ddbMock
      .on(UpdateCommand)
      .resolvesOnce({})
      .resolvesOnce({})
      .resolvesOnce({})
      .resolvesOnce({})
      .resolvesOnce({})
      .rejectsOnce(condFail);

    for (let i = 0; i < RATE_LIMITS.chat.limit; i += 1) {
      expect(await checkRateLimit("u-1", "chat", 105)).toBe(true);
    }
    expect(await checkRateLimit("u-1", "chat", 105)).toBe(false);

    const first = ddbMock.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(first?.Key).toEqual({ PK: "RATE#u-1", SK: "chat#100" });
    expect(first?.ExpressionAttributeValues?.[":exp"]).toBe(110);
    expect(first?.ExpressionAttributeValues?.[":limit"]).toBe(5);
  });

  it("allows 10 sync calls in one 10s window and rejects the 11th", async () => {
    const condFail = Object.assign(new Error("limit"), {
      name: "ConditionalCheckFailedException",
    });
    let chain = ddbMock.on(UpdateCommand);
    for (let i = 0; i < RATE_LIMITS.sync.limit; i += 1) {
      chain = chain.resolvesOnce({});
    }
    chain.rejectsOnce(condFail);

    for (let i = 0; i < RATE_LIMITS.sync.limit; i += 1) {
      expect(await checkRateLimit("u-1", "sync", 209)).toBe(true);
    }
    expect(await checkRateLimit("u-1", "sync", 209)).toBe(false);

    const first = ddbMock.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(first?.Key).toEqual({ PK: "RATE#u-1", SK: "sync#200" });
    expect(first?.ExpressionAttributeValues?.[":exp"]).toBe(210);
    expect(first?.ExpressionAttributeValues?.[":limit"]).toBe(10);
  });

  it("uses a new sort key in the next 10s window", async () => {
    ddbMock.on(UpdateCommand).resolves({});
    expect(await checkRateLimit("u-1", "chat", 109)).toBe(true);
    expect(await checkRateLimit("u-1", "chat", 110)).toBe(true);

    const calls = ddbMock.commandCalls(UpdateCommand);
    expect(calls[0]?.args[0].input.Key).toEqual({
      PK: "RATE#u-1",
      SK: "chat#100",
    });
    expect(calls[1]?.args[0].input.Key).toEqual({
      PK: "RATE#u-1",
      SK: "chat#110",
    });
  });

  it("rethrows non-conditional DynamoDB errors", async () => {
    ddbMock.on(UpdateCommand).rejects(new Error("ddb down"));
    await expect(checkRateLimit("u-1", "chat", 100)).rejects.toThrow(
      "ddb down",
    );
  });
});

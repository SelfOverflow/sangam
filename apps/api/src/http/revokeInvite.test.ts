import {
  DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "../auth";
import { handler } from "./revokeInvite";

const ddbMock = mockClient(DynamoDBDocumentClient);
const VALID_HASH = "a".repeat(64);

function makeEvent(hash?: string): APIGatewayProxyEventV2 {
  return {
    headers: { authorization: "Bearer valid.sentinel.jwt" },
    pathParameters: hash === undefined ? undefined : { hash },
  } as unknown as APIGatewayProxyEventV2;
}

beforeEach(() => {
  ddbMock.reset();
  vi.restoreAllMocks();
});

describe("DELETE /invites/:hash handler", () => {
  it("marks isActive = false for the host and succeeds idempotently", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-host" });
    ddbMock
      .on(GetCommand, { Key: { PK: `INVITE#${VALID_HASH}`, SK: "META" } })
      .resolves({
        Item: {
          PK: `INVITE#${VALID_HASH}`,
          SK: "META",
          channelId: "ch-1",
          isActive: false,
        },
      });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } })
      .resolves({ Item: { PK: "CHAN#ch-1", SK: "META", creatorId: "u-host" } });
    ddbMock.on(UpdateCommand).resolves({});

    const res = await handler(makeEvent(VALID_HASH.toUpperCase()));
    expect(res.statusCode).toBe(200);
    expect(res.headers?.["x-content-type-options"]).toBe("nosniff");
    expect(JSON.parse(res.body ?? "{}")).toEqual({ revoked: true });

    const calls = ddbMock.commandCalls(UpdateCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args[0].input).toMatchObject({
      TableName: "SangamTable",
      Key: { PK: `INVITE#${VALID_HASH}`, SK: "META" },
      UpdateExpression: "SET isActive = :inactive",
      ExpressionAttributeValues: { ":inactive": false },
    });
  });

  it("blocks non-hosts with 403 and performs no update", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({
      userId: "u-viewer",
    });
    ddbMock
      .on(GetCommand, { Key: { PK: `INVITE#${VALID_HASH}`, SK: "META" } })
      .resolves({ Item: { channelId: "ch-1", isActive: true } });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } })
      .resolves({ Item: { creatorId: "u-host" } });

    const res = await handler(makeEvent(VALID_HASH));
    expect(res.statusCode).toBe(403);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it("returns 404 when invite or channel does not exist", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-host" });
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    expect((await handler(makeEvent(VALID_HASH))).statusCode).toBe(404);

    ddbMock
      .on(GetCommand, { Key: { PK: `INVITE#${VALID_HASH}`, SK: "META" } })
      .resolves({ Item: { channelId: "ch-missing", isActive: true } });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-missing", SK: "META" } })
      .resolves({ Item: undefined });
    expect((await handler(makeEvent(VALID_HASH))).statusCode).toBe(404);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it("returns 400 for invalid hash and 401 when unauthenticated", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-host" });
    expect((await handler(makeEvent("not-a-hash"))).statusCode).toBe(400);

    vi.spyOn(auth, "verifyRequestAuth").mockRejectedValue(new auth.AuthError());
    expect((await handler(makeEvent(VALID_HASH))).statusCode).toBe(401);
  });
});

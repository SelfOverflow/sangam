import { createHash } from "node:crypto";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
} from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "../auth";
import { handler } from "./createInvite";

const ddbMock = mockClient(DynamoDBDocumentClient);

function makeEvent(id?: string): APIGatewayProxyEventV2 {
  return {
    headers: { authorization: "Bearer valid.sentinel.jwt" },
    pathParameters: id === undefined ? undefined : { id },
  } as unknown as APIGatewayProxyEventV2;
}

beforeEach(() => {
  ddbMock.reset();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /channels/:id/invites handler", () => {
  it("generates a random token and stores only its SHA-256 hash in INVITE#<hash> | META", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-host" });
    ddbMock.on(GetCommand).resolves({
      Item: { PK: "CHAN#ch-1", SK: "META", creatorId: "u-host" },
    });
    ddbMock.on(PutCommand).resolves({});

    const res = await handler(makeEvent("ch-1"));
    expect(res.statusCode).toBe(201);
    expect(res.headers?.["x-content-type-options"]).toBe("nosniff");

    const body = JSON.parse(res.body ?? "{}") as {
      inviteToken: string;
      expiresAt: number;
    };
    expect(body.inviteToken.length).toBeGreaterThanOrEqual(32);
    expect(body.expiresAt).toBe(1_700_000_000 + 604_800);

    const expectedHash = createHash("sha256")
      .update(body.inviteToken)
      .digest("hex");
    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    const item = calls[0]?.args[0].input.Item;
    expect(item).toEqual({
      PK: `INVITE#${expectedHash}`,
      SK: "META",
      channelId: "ch-1",
      isActive: true,
      expiresAt: 1_700_000_000 + 604_800,
    });
    expect(JSON.stringify(item)).not.toContain(body.inviteToken);
  });

  it("returns 403 when caller is not channel host", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({
      userId: "u-viewer",
    });
    ddbMock.on(GetCommand).resolves({
      Item: { PK: "CHAN#ch-1", SK: "META", creatorId: "u-host" },
    });

    const res = await handler(makeEvent("ch-1"));
    expect(res.statusCode).toBe(403);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it("returns 404 when channel does not exist", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-host" });
    ddbMock.on(GetCommand).resolves({ Item: undefined });

    const res = await handler(makeEvent("missing-ch"));
    expect(res.statusCode).toBe(404);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it("returns 400 for invalid channel id and 401 when unauthenticated", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-host" });
    expect((await handler(makeEvent("ch#bad"))).statusCode).toBe(400);

    vi.spyOn(auth, "verifyRequestAuth").mockRejectedValue(new auth.AuthError());
    expect((await handler(makeEvent("ch-1"))).statusCode).toBe(401);
  });
});

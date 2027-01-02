import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "../auth";
import { handler } from "./createChannel";

const ddbMock = mockClient(DynamoDBDocumentClient);

function makeEvent(body?: string): APIGatewayProxyEventV2 {
  return {
    headers: { authorization: "Bearer valid.sentinel.jwt" },
    body,
  } as unknown as APIGatewayProxyEventV2;
}

beforeEach(() => {
  ddbMock.reset();
  vi.restoreAllMocks();
});

describe("POST /channels handler", () => {
  it("writes CHAN#<id> | META with hostOnly and permanentChat flags and returns 201", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({
      userId: "u-host-1",
    });
    ddbMock.on(PutCommand).resolves({});

    const res = await handler(
      makeEvent(
        JSON.stringify({
          title: "Movie Night",
          hostOnly: true,
          permanentChat: false,
        }),
      ),
    );

    expect(res.statusCode).toBe(201);
    expect(res.headers?.["content-type"]).toBe("application/json");
    expect(res.headers?.["x-content-type-options"]).toBe("nosniff");

    const body = JSON.parse(res.body ?? "{}");
    expect(body).toMatchObject({
      creatorId: "u-host-1",
      title: "Movie Night",
      hostOnly: true,
      permanentChat: false,
      videoId: null,
      state: "PAUSED",
      positionSec: 0,
    });

    const calls = ddbMock.commandCalls(PutCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args[0].input).toMatchObject({
      TableName: "SangamTable",
      ConditionExpression: "attribute_not_exists(PK)",
      Item: {
        PK: `CHAN#${body.channelId}`,
        SK: "META",
        creatorId: "u-host-1",
        title: "Movie Night",
        hostOnly: true,
        permanentChat: false,
        videoId: null,
        state: "PAUSED",
        positionSec: 0,
      },
    });
  });

  it("returns 401 when auth fails", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockRejectedValue(new auth.AuthError());

    const res = await handler(makeEvent(JSON.stringify({ title: "Room" })));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it.each([
    undefined,
    "{bad-json",
    JSON.stringify({
      title: "Room",
      hostOnly: true,
      permanentChat: false,
      email: "a@b.test",
    }),
    JSON.stringify({ title: "", hostOnly: true, permanentChat: false }),
  ])("returns 400 for invalid body %s", async (body) => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({
      userId: "u-host-1",
    });

    const res = await handler(makeEvent(body));
    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it("returns 500 without leaking details when DynamoDB fails", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({
      userId: "u-host-1",
    });
    ddbMock.on(PutCommand).rejects(new Error("secret db detail"));

    const res = await handler(
      makeEvent(
        JSON.stringify({
          title: "Room",
          hostOnly: false,
          permanentChat: true,
        }),
      ),
    );
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("secret db detail");
  });
});

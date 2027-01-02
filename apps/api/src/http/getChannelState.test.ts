import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "../auth";
import { handler } from "./getChannelState";

const ddbMock = mockClient(DynamoDBDocumentClient);
const VID = "dQw4w9WgXcQ";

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

const CHANNEL_META_ITEM = {
  PK: "CHAN#ch-1",
  SK: "META",
  channelId: "ch-1",
  creatorId: "u-host",
  title: "Watch Party",
  hostOnly: false,
  permanentChat: true,
  videoId: VID,
  state: "PLAYING",
  positionSec: 120,
  updatedAtMs: 10_000,
};

describe("GET /channels/:id/state handler", () => {
  it("returns 200 with sorted queue and server-computed PLAYING position for a member", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(15_500);
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-1" });

    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } })
      .resolves({ Item: CHANNEL_META_ITEM });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "MEMBER#u-1" } })
      .resolves({
        Item: { PK: "CHAN#ch-1", SK: "MEMBER#u-1", role: "VIEWER" },
      });
    ddbMock.on(QueryCommand).resolves({
      Items: [
        {
          PK: "CHAN#ch-1",
          SK: "QUEUE#2000",
          videoId: VID,
          title: "Second",
          position: 2000,
          addedBy: "u-1",
        },
        {
          PK: "CHAN#ch-1",
          SK: "QUEUE#1000",
          videoId: VID,
          title: "First",
          position: 1000,
          addedBy: "u-host",
        },
      ],
    });

    const res = await handler(makeEvent("ch-1"));
    expect(res.statusCode).toBe(200);
    expect(res.headers?.["x-content-type-options"]).toBe("nosniff");

    const body = JSON.parse(res.body ?? "{}");
    expect(body.currentPosition).toBe(125.5);
    expect(body.queue.map((q: { title: string }) => q.title)).toEqual([
      "First",
      "Second",
    ]);
  });

  it("returns 200 for the channel creator without a MEMBER# lookup", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(15_500);
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-host" });

    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } })
      .resolves({ Item: CHANNEL_META_ITEM });
    ddbMock.on(QueryCommand).resolves({ Items: [] });

    const res = await handler(makeEvent("ch-1"));
    expect(res.statusCode).toBe(200);
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(1);
  });

  it("returns 404 when caller is neither creator nor member", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({
      userId: "u-outsider",
    });

    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } })
      .resolves({ Item: CHANNEL_META_ITEM });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "MEMBER#u-outsider" } })
      .resolves({ Item: undefined });

    const res = await handler(makeEvent("ch-1"));
    expect(res.statusCode).toBe(404);
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it("returns 404 when channel does not exist", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-1" });
    ddbMock.on(GetCommand).resolves({ Item: undefined });

    const res = await handler(makeEvent("missing-ch"));
    expect(res.statusCode).toBe(404);
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it.each([undefined, "", "ch#META", "../admin"])(
    "returns 400 for invalid channel id %s",
    async (id) => {
      vi.spyOn(auth, "verifyRequestAuth").mockResolvedValue({ userId: "u-1" });

      const res = await handler(makeEvent(id));
      expect(res.statusCode).toBe(400);
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0);
    },
  );

  it("returns 401 when auth fails", async () => {
    vi.spyOn(auth, "verifyRequestAuth").mockRejectedValue(new auth.AuthError());

    const res = await handler(makeEvent("ch-1"));
    expect(res.statusCode).toBe(401);
  });
});

import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as broadcast from "../broadcast";
import * as rateLimit from "../rateLimit";
import { handler } from "./sync";

const ddbMock = mockClient(DynamoDBDocumentClient);
const VID = "dQw4w9WgXcQ";

function makeEvent(body: unknown): broadcast.WsMessageEvent {
  return {
    requestContext: {
      connectionId: "conn-1=",
      domainName: "ws.example",
      stage: "prod",
    },
    body: JSON.stringify(body),
  };
}

function mockSession(
  role: "HOST" | "MOD" | "VIEWER",
  overrides: { hostOnly?: boolean; videoId?: string | null } = {},
) {
  vi.spyOn(broadcast, "loadWsSession").mockResolvedValue({
    ok: true,
    connectionId: "conn-1=",
    channelId: "ch-1",
    userId: "u-1",
    role,
    channel: {
      channelId: "ch-1",
      creatorId: "u-host",
      title: "Room",
      hostOnly: overrides.hostOnly ?? true,
      permanentChat: true,
      videoId: overrides.videoId === undefined ? VID : overrides.videoId,
      state: "PAUSED",
      positionSec: 10,
      updatedAtMs: 1_000,
    },
  });
}

beforeEach(() => {
  ddbMock.reset();
  vi.restoreAllMocks();
  vi.spyOn(broadcast, "broadcastToChannel").mockResolvedValue({
    sent: 1,
    cleaned: 0,
  });
  vi.spyOn(broadcast, "sendToConnection").mockResolvedValue(true);
  vi.spyOn(rateLimit, "checkRateLimit").mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ws sync handler", () => {
  it("blocks VIEWER when hostOnly is true without mutating or broadcasting", async () => {
    mockSession("VIEWER", { hostOnly: true });
    const rateSpy = vi.spyOn(rateLimit, "checkRateLimit");

    const res = await handler(makeEvent({ action: "PLAY", positionSec: 5 }));
    expect(res.statusCode).toBe(403);
    expect(rateSpy).not.toHaveBeenCalled();
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(broadcast.broadcastToChannel).not.toHaveBeenCalled();
    expect(broadcast.sendToConnection).toHaveBeenCalledWith(
      "https://ws.example/prod",
      "conn-1=",
      { error: "Forbidden" },
      "ch-1",
    );
  });

  it("allows VIEWER when hostOnly is false and allows HOST/MOD when hostOnly is true", async () => {
    ddbMock.on(UpdateCommand).resolves({});
    mockSession("VIEWER", { hostOnly: false });
    expect(
      (await handler(makeEvent({ action: "PAUSE", positionSec: 12 })))
        .statusCode,
    ).toBe(200);

    mockSession("MOD", { hostOnly: true });
    expect(
      (await handler(makeEvent({ action: "SEEK", seekSec: 42 }))).statusCode,
    ).toBe(200);
  });

  it("returns 429 when sync rate limit is exceeded", async () => {
    mockSession("HOST");
    vi.spyOn(rateLimit, "checkRateLimit").mockResolvedValue(false);

    const res = await handler(makeEvent({ action: "PAUSE", positionSec: 0 }));
    expect(res.statusCode).toBe(429);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(broadcast.broadcastToChannel).not.toHaveBeenCalled();
  });

  it("PLAY updates state and rejects with 400 when channel has no videoId", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(50_000);
    ddbMock.on(UpdateCommand).resolves({});

    mockSession("HOST", { videoId: null });
    expect(
      (await handler(makeEvent({ action: "PLAY", positionSec: 0 }))).statusCode,
    ).toBe(400);

    mockSession("HOST", { videoId: VID });
    const res = await handler(makeEvent({ action: "PLAY", positionSec: 33 }));
    expect(res.statusCode).toBe(200);
    expect(
      ddbMock.commandCalls(UpdateCommand)[0]?.args[0].input
        .ExpressionAttributeValues,
    ).toEqual({
      ":state": "PLAYING",
      ":pos": 33,
      ":now": 50_000,
      ":strType": "S",
    });
  });

  it("QUEUE_ADD writes QUEUE#<videoId> with fractional position and returns 409 on duplicate", async () => {
    mockSession("HOST");
    const dup = Object.assign(new Error("exists"), {
      name: "ConditionalCheckFailedException",
    });
    ddbMock.on(PutCommand).resolvesOnce({}).rejectsOnce(dup);

    const res = await handler(
      makeEvent({
        action: "QUEUE_ADD",
        videoId: VID,
        title: "Track",
        prevPosition: 1000,
        nextPosition: 2000,
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item).toEqual({
      PK: "CHAN#ch-1",
      SK: `QUEUE#${VID}`,
      videoId: VID,
      title: "Track",
      position: 1500,
      addedBy: "u-1",
    });

    expect(
      (
        await handler(
          makeEvent({
            action: "QUEUE_ADD",
            videoId: VID,
            title: "Track",
            prevPosition: 1000,
            nextPosition: 2000,
          }),
        )
      ).statusCode,
    ).toBe(409);
  });

  it("QUEUE_REMOVE deletes QUEUE#<videoId> matching position and returns 404 on mismatch", async () => {
    mockSession("HOST");
    const miss = Object.assign(new Error("missing"), {
      name: "ConditionalCheckFailedException",
    });
    ddbMock.on(DeleteCommand).resolvesOnce({}).rejectsOnce(miss);

    expect(
      (
        await handler(
          makeEvent({ action: "QUEUE_REMOVE", videoId: VID, position: 1500 }),
        )
      ).statusCode,
    ).toBe(200);

    expect(
      (
        await handler(
          makeEvent({ action: "QUEUE_REMOVE", videoId: VID, position: 1500 }),
        )
      ).statusCode,
    ).toBe(404);
  });

  it("QUEUE_REORDER updates only the moved item's fractional position", async () => {
    mockSession("HOST");
    ddbMock.on(UpdateCommand).resolves({});

    const res = await handler(
      makeEvent({
        action: "QUEUE_REORDER",
        videoId: VID,
        fromPosition: 3000,
        prevPosition: 1000,
        nextPosition: 2000,
      }),
    );
    expect(res.statusCode).toBe(200);

    const calls = ddbMock.commandCalls(UpdateCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args[0].input.Key).toEqual({
      PK: "CHAN#ch-1",
      SK: `QUEUE#${VID}`,
    });
    expect(calls[0]?.args[0].input.UpdateExpression).toBe("SET #pos = :newPos");
    expect(calls[0]?.args[0].input.ExpressionAttributeValues).toEqual({
      ":newPos": 1500,
      ":fromPos": 3000,
    });
  });

  it("QUEUE_CLEAR deletes all queue items in chunks of 25 via BatchWriteCommand", async () => {
    mockSession("HOST");
    const items = Array.from({ length: 27 }, (_, i) => ({
      PK: "CHAN#ch-1",
      SK: `QUEUE#vid${i}`,
    }));
    ddbMock.on(QueryCommand).resolves({ Items: items });
    ddbMock.on(BatchWriteCommand).resolves({ UnprocessedItems: {} });

    const res = await handler(makeEvent({ action: "QUEUE_CLEAR" }));
    expect(res.statusCode).toBe(200);

    const batches = ddbMock.commandCalls(BatchWriteCommand);
    expect(batches).toHaveLength(2);
    expect(batches[0]?.args[0].input.RequestItems?.SangamTable).toHaveLength(
      25,
    );
    expect(batches[1]?.args[0].input.RequestItems?.SangamTable).toHaveLength(2);
  });
});

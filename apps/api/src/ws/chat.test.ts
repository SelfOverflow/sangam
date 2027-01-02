import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as broadcast from "../broadcast";
import * as rateLimit from "../rateLimit";
import { handler } from "./chat";

const ddbMock = mockClient(DynamoDBDocumentClient);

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

function mockSession(permanentChat: boolean, hostOnly = true) {
  vi.spyOn(broadcast, "loadWsSession").mockResolvedValue({
    ok: true,
    connectionId: "conn-1=",
    channelId: "ch-1",
    userId: "u-viewer-1234",
    role: "VIEWER",
    channel: {
      channelId: "ch-1",
      creatorId: "u-host",
      title: "Room",
      hostOnly,
      permanentChat,
      videoId: null,
      state: "PAUSED",
      positionSec: 0,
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

describe("ws chat handler", () => {
  it("allows VIEWER on hostOnly: true and sets 30-day TTL when permanentChat is false", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    mockSession(false, true);
    ddbMock.on(PutCommand).resolves({});

    const res = await handler(
      makeEvent({ action: "SEND_MESSAGE", text: "Hello room" }),
    );
    expect(res.statusCode).toBe(200);

    const item = ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item;
    expect(item?.PK).toBe("CHAN#ch-1");
    expect(String(item?.SK)).toMatch(/^MSG#001700000000000#/);
    expect(item?.username).toBe("u-viewer");
    expect(item?.avatarUrl).toBeNull();
    expect(item?.text).toBe("Hello room");
    expect(item?.expiresAt).toBe(1_700_000_000 + 2_592_000);
    expect(broadcast.broadcastToChannel).toHaveBeenCalledTimes(1);
  });

  it("omits expiresAt when permanentChat is true", async () => {
    mockSession(true, false);
    ddbMock.on(PutCommand).resolves({});

    const res = await handler(
      makeEvent({ action: "SEND_MESSAGE", text: "Permanent note" }),
    );
    expect(res.statusCode).toBe(200);

    const item = ddbMock.commandCalls(PutCommand)[0]?.args[0].input.Item;
    expect(item).toBeDefined();
    expect("expiresAt" in (item ?? {})).toBe(false);
  });

  it("rejects spoofed username or email fields with 400", async () => {
    mockSession(true);
    const res = await handler(
      makeEvent({
        action: "SEND_MESSAGE",
        text: "Hi",
        username: "admin",
        email: "sentinel@example.test",
      }),
    );
    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
    expect(broadcast.broadcastToChannel).not.toHaveBeenCalled();
  });

  it("returns 429 when chat rate limit is exceeded", async () => {
    mockSession(false);
    vi.spyOn(rateLimit, "checkRateLimit").mockResolvedValue(false);

    const res = await handler(
      makeEvent({ action: "SEND_MESSAGE", text: "Spam" }),
    );
    expect(res.statusCode).toBe(429);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
    expect(broadcast.broadcastToChannel).not.toHaveBeenCalled();
  });
});

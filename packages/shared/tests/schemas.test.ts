import { describe, expect, it } from "vitest";
import {
  ChannelStateResponseSchema,
  ChatMessageEventSchema,
  CreateChannelRequestSchema,
  CreateInviteResponseSchema,
  InviteParamsSchema,
  WebSocketMessageSchema,
} from "../src/schemas";

const VID = "dQw4w9WgXcQ";
const HASH = "a".repeat(64);
const ch = { title: "Room", hostOnly: true, permanentChat: false };
const msg = {
  msgId: "m1",
  senderId: "u1",
  username: "alex",
  avatarUrl: "https://example.com/a.png" as string | null,
  text: "hi",
  createdAtMs: 1,
};

describe("HTTP and chat schemas", () => {
  it("accepts valid channel, state, invite, and chat payloads", () => {
    expect(
      CreateChannelRequestSchema.parse({ ...ch, title: "  Room  " }),
    ).toEqual(ch);
    expect(
      ChannelStateResponseSchema.parse({
        channel: {
          ...ch,
          channelId: "ch-1",
          creatorId: "u-1",
          videoId: VID,
          state: "PLAYING",
          positionSec: 12.5,
          updatedAtMs: 1000,
        },
        queue: [
          { videoId: VID, title: "Song", position: 1000, addedBy: "u-1" },
        ],
        currentPosition: 14,
      }).currentPosition,
    ).toBe(14);
    expect(
      CreateInviteResponseSchema.parse({ inviteToken: "i", expiresAt: 99 })
        .expiresAt,
    ).toBe(99);
    expect(InviteParamsSchema.parse({ hash: HASH }).hash).toBe(HASH);
    expect(ChatMessageEventSchema.safeParse(msg).success).toBe(true);
  });

  it.each([
    [CreateChannelRequestSchema, { ...ch, title: "x".repeat(121) }],
    [CreateChannelRequestSchema, { ...ch, title: "   " }],
    [CreateChannelRequestSchema, { ...ch, email: "a@b.test" }],
    [InviteParamsSchema, { hash: "short" }],
    [ChatMessageEventSchema, { ...msg, username: "a".repeat(41) }],
    [ChatMessageEventSchema, { ...msg, avatarUrl: "http://example.com/a" }],
    [ChatMessageEventSchema, { ...msg, avatarUrl: "javascript:alert(1)" }],
    [ChatMessageEventSchema, { ...msg, sub: "s1" }],
  ])("rejects invalid or PII-bearing payload #%#", (schema, data) => {
    expect(schema.safeParse(data).success).toBe(false);
  });
});

describe("WebSocketMessageSchema", () => {
  it.each([
    { action: "PLAY", positionSec: 0 },
    { action: "PAUSE", positionSec: 12.5 },
    { action: "SEEK", seekSec: 30 },
    {
      action: "QUEUE_ADD",
      videoId: VID,
      title: "T",
      prevPosition: 1000,
      nextPosition: 2000,
    },
    { action: "QUEUE_REMOVE", videoId: VID, position: 1500 },
    {
      action: "QUEUE_REORDER",
      videoId: VID,
      fromPosition: 1500,
      prevPosition: null,
      nextPosition: 1000,
    },
    { action: "QUEUE_CLEAR" },
    { action: "SEND_MESSAGE", text: "hello world" },
  ])("accepts valid message %#", (event) => {
    expect(WebSocketMessageSchema.safeParse(event).success).toBe(true);
  });

  it.each([
    { action: "UNKNOWN" },
    { action: "PLAY", positionSec: -1 },
    { action: "SEEK", seekSec: Number.POSITIVE_INFINITY },
    {
      action: "QUEUE_ADD",
      videoId: "bad",
      title: "T",
      prevPosition: null,
      nextPosition: null,
    },
    { action: "SEND_MESSAGE", text: "x".repeat(501) },
    { action: "SEND_MESSAGE", text: "hi", ip: "127.0.0.1" },
    { action: "QUEUE_CLEAR", email: "a@b.test" },
  ])("rejects invalid or PII-bearing message %#", (event) => {
    expect(WebSocketMessageSchema.safeParse(event).success).toBe(false);
  });
});

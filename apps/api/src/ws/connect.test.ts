import { createHash } from "node:crypto";
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "../auth";
import { handler, type WsConnectEvent } from "./connect";

const ddbMock = mockClient(DynamoDBDocumentClient);
const INVITE_TOKEN = "inv_token_1234567890_abcdefghijklmnop";
const INVITE_HASH = createHash("sha256").update(INVITE_TOKEN).digest("hex");

function makeEvent(overrides: Partial<WsConnectEvent> = {}): WsConnectEvent {
  return {
    requestContext: { connectionId: "conn-abc123=" },
    queryStringParameters: { channelId: "ch-1" },
    headers: { "Sec-WebSocket-Protocol": "sangam, valid.jwt.token" },
    ...overrides,
  } as WsConnectEvent;
}

beforeEach(() => {
  ddbMock.reset();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("$connect handler", () => {
  it.each([
    { token: "secret" },
    { JWT: "secret" },
    { auth: "secret" },
    { Authorization: "Bearer secret" },
    { inviteToken: "secret" },
  ])("rejects secret query parameter %o with 401 before auth/DB", async (q) => {
    const verifySpy = vi.spyOn(auth, "verifyJwtToken");
    const res = await handler(
      makeEvent({ queryStringParameters: { channelId: "ch-1", ...q } }),
    );
    expect(res.statusCode).toBe(401);
    expect(verifySpy).not.toHaveBeenCalled();
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0);
  });

  it.each([
    undefined,
    {},
    { "sec-websocket-protocol": "" },
    {
      "sec-websocket-protocol": "sangam, a.b.c",
      "Sec-WebSocket-Protocol": "sangam, d.e.f",
    },
    { "sec-websocket-protocol": "other, valid.jwt" },
    { "sec-websocket-protocol": "sangam" },
    { "sec-websocket-protocol": "sangam, valid.jwt, extra" },
    { "sec-websocket-protocol": "sangam, bad\x00jwt" },
    { "sec-websocket-protocol": "\r\nsangam, valid.jwt" },
    { "sec-websocket-protocol": "sangam, valid.jwt, invite.short" },
  ])("rejects invalid Sec-WebSocket-Protocol %o with 401", async (headers) => {
    const res = await handler(
      makeEvent({ headers: headers as WsConnectEvent["headers"] }),
    );
    expect(res.statusCode).toBe(401);
  });

  it("rejects invalid connectionId or channelId with 400", async () => {
    expect(
      (await handler(makeEvent({ requestContext: { connectionId: "bad#id" } })))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await handler(
          makeEvent({ queryStringParameters: { channelId: "a#b" } }),
        )
      ).statusCode,
    ).toBe(400);
  });

  it("returns 404 when channel does not exist and 500 on channelId mismatch", async () => {
    vi.spyOn(auth, "verifyJwtToken").mockResolvedValue({ userId: "u-host" });
    ddbMock.on(GetCommand).resolves({ Item: undefined });
    expect((await handler(makeEvent())).statusCode).toBe(404);

    ddbMock.on(GetCommand).resolves({
      Item: {
        PK: "CHAN#ch-1",
        SK: "META",
        channelId: "other",
        creatorId: "u-host",
      },
    });
    expect((await handler(makeEvent())).statusCode).toBe(500);
  });

  it("writes dual 24h TTL CONN# items for HOST and echoes only sangam", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    vi.spyOn(auth, "verifyJwtToken").mockResolvedValue({ userId: "u-host" });
    ddbMock.on(GetCommand).resolves({
      Item: {
        PK: "CHAN#ch-1",
        SK: "META",
        channelId: "ch-1",
        creatorId: "u-host",
      },
    });
    ddbMock.on(TransactWriteCommand).resolves({});

    const res = await handler(makeEvent());
    expect(res.statusCode).toBe(200);
    expect(res.headers).toEqual({ "Sec-WebSocket-Protocol": "sangam" });

    const items =
      ddbMock.commandCalls(TransactWriteCommand)[0]?.args[0].input
        .TransactItems ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]?.Put?.Item).toEqual({
      PK: "CHAN#ch-1",
      SK: "CONN#conn-abc123=",
      userId: "u-host",
      role: "HOST",
      expiresAt: 1_700_000_000 + 86_400,
    });
    expect(items[1]?.Put?.Item).toEqual({
      PK: "CONN#conn-abc123=",
      SK: "META",
      channelId: "ch-1",
      userId: "u-host",
      role: "HOST",
      expiresAt: 1_700_000_000 + 86_400,
    });
  });

  it("uses stored role for existing MEMBER# without writing a new MEMBER#", async () => {
    vi.spyOn(auth, "verifyJwtToken").mockResolvedValue({ userId: "u-mod" });
    ddbMock.on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } }).resolves({
      Item: {
        PK: "CHAN#ch-1",
        SK: "META",
        channelId: "ch-1",
        creatorId: "u-host",
      },
    });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "MEMBER#u-mod" } })
      .resolves({ Item: { role: "MOD" } });
    ddbMock.on(TransactWriteCommand).resolves({});

    const res = await handler(makeEvent());
    expect(res.statusCode).toBe(200);
    const items =
      ddbMock.commandCalls(TransactWriteCommand)[0]?.args[0].input
        .TransactItems ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]?.Put?.Item?.role).toBe("MOD");
  });

  it("joins via valid invite atomically with ConditionCheck and MEMBER# write", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    vi.spyOn(auth, "verifyJwtToken").mockResolvedValue({ userId: "u-new" });
    ddbMock.on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } }).resolves({
      Item: {
        PK: "CHAN#ch-1",
        SK: "META",
        channelId: "ch-1",
        creatorId: "u-host",
      },
    });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "MEMBER#u-new" } })
      .resolves({ Item: undefined });
    ddbMock
      .on(GetCommand, { Key: { PK: `INVITE#${INVITE_HASH}`, SK: "META" } })
      .resolves({
        Item: {
          channelId: "ch-1",
          isActive: true,
          expiresAt: 1_700_000_500,
        },
      });
    ddbMock.on(TransactWriteCommand).resolves({});

    const res = await handler(
      makeEvent({
        headers: {
          "Sec-WebSocket-Protocol": `sangam, valid.jwt.token, invite.${INVITE_TOKEN}`,
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers).toEqual({ "Sec-WebSocket-Protocol": "sangam" });

    const items =
      ddbMock.commandCalls(TransactWriteCommand)[0]?.args[0].input
        .TransactItems ?? [];
    expect(items).toHaveLength(4);
    expect(items[2]?.ConditionCheck?.Key).toEqual({
      PK: `INVITE#${INVITE_HASH}`,
      SK: "META",
    });
    expect(items[3]?.Put?.Item).toEqual({
      PK: "CHAN#ch-1",
      SK: "MEMBER#u-new",
      role: "VIEWER",
      joinedAtMs: 1_700_000_000_000,
    });
  });

  it("returns 403 for non-member without invite or with inactive/expired/wrong-channel invite", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    vi.spyOn(auth, "verifyJwtToken").mockResolvedValue({ userId: "u-out" });
    ddbMock.on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } }).resolves({
      Item: {
        PK: "CHAN#ch-1",
        SK: "META",
        channelId: "ch-1",
        creatorId: "u-host",
      },
    });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "MEMBER#u-out" } })
      .resolves({ Item: undefined });

    expect((await handler(makeEvent())).statusCode).toBe(403);

    for (const badInvite of [
      undefined,
      { channelId: "ch-other", isActive: true, expiresAt: 1_700_000_500 },
      { channelId: "ch-1", isActive: false, expiresAt: 1_700_000_500 },
      { channelId: "ch-1", isActive: true, expiresAt: 1_699_999_999 },
    ]) {
      ddbMock
        .on(GetCommand, { Key: { PK: `INVITE#${INVITE_HASH}`, SK: "META" } })
        .resolves({ Item: badInvite });
      const res = await handler(
        makeEvent({
          headers: {
            "Sec-WebSocket-Protocol": `sangam, valid.jwt, invite.${INVITE_TOKEN}`,
          },
        }),
      );
      expect(res.statusCode).toBe(403);
    }
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it("maps TransactionCanceledException to 403 on invite check failure and 409 otherwise, and AuthConfigError to 500", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    vi.spyOn(auth, "verifyJwtToken").mockResolvedValue({ userId: "u-new" });
    ddbMock.on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } }).resolves({
      Item: {
        PK: "CHAN#ch-1",
        SK: "META",
        channelId: "ch-1",
        creatorId: "u-host",
      },
    });
    ddbMock
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "MEMBER#u-new" } })
      .resolves({ Item: undefined });
    ddbMock
      .on(GetCommand, { Key: { PK: `INVITE#${INVITE_HASH}`, SK: "META" } })
      .resolves({
        Item: { channelId: "ch-1", isActive: true, expiresAt: 1_700_000_500 },
      });

    const inviteRace = Object.assign(new Error("canceled"), {
      name: "TransactionCanceledException",
      CancellationReasons: [
        { Code: "None" },
        { Code: "None" },
        { Code: "ConditionalCheckFailed" },
        { Code: "None" },
      ],
    });
    const conflict = Object.assign(new Error("canceled"), {
      name: "TransactionCanceledException",
      CancellationReasons: [{ Code: "ConditionalCheckFailed" }],
    });
    ddbMock
      .on(TransactWriteCommand)
      .rejectsOnce(inviteRace)
      .rejectsOnce(conflict);

    expect(
      (
        await handler(
          makeEvent({
            headers: {
              "Sec-WebSocket-Protocol": `sangam, valid.jwt, invite.${INVITE_TOKEN}`,
            },
          }),
        )
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await handler(
          makeEvent({
            headers: {
              "Sec-WebSocket-Protocol": `sangam, valid.jwt, invite.${INVITE_TOKEN}`,
            },
          }),
        )
      ).statusCode,
    ).toBe(409);

    vi.spyOn(auth, "verifyJwtToken").mockRejectedValue(
      new auth.AuthConfigError("missing"),
    );
    expect((await handler(makeEvent())).statusCode).toBe(500);
  });
});

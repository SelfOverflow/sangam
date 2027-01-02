import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { handler, type WsDisconnectEvent } from "./disconnect";

const ddbMock = mockClient(DynamoDBDocumentClient);

function makeEvent(connectionId?: string): WsDisconnectEvent {
  return {
    requestContext: connectionId === undefined ? undefined : { connectionId },
  };
}

beforeEach(() => {
  ddbMock.reset();
});

describe("$disconnect handler", () => {
  it("reads CONN#<id> | META and deletes both CONN# rows atomically", async () => {
    ddbMock
      .on(GetCommand, { Key: { PK: "CONN#conn-abc123=", SK: "META" } })
      .resolves({
        Item: {
          PK: "CONN#conn-abc123=",
          SK: "META",
          channelId: "ch-1",
          userId: "u-host",
          role: "HOST",
        },
      });
    ddbMock.on(TransactWriteCommand).resolves({});

    const res = await handler(makeEvent("conn-abc123="));
    expect(res.statusCode).toBe(200);

    const items =
      ddbMock.commandCalls(TransactWriteCommand)[0]?.args[0].input
        .TransactItems ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]?.Delete?.Key).toEqual({
      PK: "CONN#conn-abc123=",
      SK: "META",
    });
    expect(items[1]?.Delete?.Key).toEqual({
      PK: "CHAN#ch-1",
      SK: "CONN#conn-abc123=",
    });
  });

  it("returns 200 idempotently when CONN# lookup row is missing", async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });

    const res = await handler(makeEvent("conn-missing="));
    expect(res.statusCode).toBe(200);
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it.each([undefined, "", "bad#id", "a".repeat(129)])(
    "returns 400 for invalid connectionId %o",
    async (connectionId) => {
      const res = await handler(makeEvent(connectionId));
      expect(res.statusCode).toBe(400);
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0);
    },
  );

  it("fails closed with 500 and deletes nothing when channelId is corrupted", async () => {
    ddbMock.on(GetCommand).resolves({
      Item: { PK: "CONN#conn-1=", SK: "META", channelId: "ch-1#OTHER" },
    });

    const res = await handler(makeEvent("conn-1="));
    expect(res.statusCode).toBe(500);
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});

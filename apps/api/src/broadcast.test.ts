import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  broadcastToChannel,
  getManagementEndpoint,
  loadWsSession,
  parseWsBody,
  sendToConnection,
} from "./broadcast";

const ddbMock = mockClient(DynamoDBDocumentClient);
const apigwMock = mockClient(ApiGatewayManagementApiClient);
const origEndpoint = process.env.WS_MANAGEMENT_ENDPOINT;

beforeEach(() => {
  ddbMock.reset();
  apigwMock.reset();
  delete process.env.WS_MANAGEMENT_ENDPOINT;
});

afterEach(() => {
  if (origEndpoint === undefined) delete process.env.WS_MANAGEMENT_ENDPOINT;
  else process.env.WS_MANAGEMENT_ENDPOINT = origEndpoint;
});

describe("getManagementEndpoint", () => {
  it("prefers WS_MANAGEMENT_ENDPOINT over requestContext", () => {
    process.env.WS_MANAGEMENT_ENDPOINT = "http://localhost:4566/ws";
    expect(
      getManagementEndpoint({ domainName: "abc.execute-api", stage: "prod" }),
    ).toBe("http://localhost:4566/ws");
  });

  it("builds https endpoint from domainName and stage or throws when missing", () => {
    expect(
      getManagementEndpoint({ domainName: "abc.example", stage: "dev" }),
    ).toBe("https://abc.example/dev");
    expect(() => getManagementEndpoint({})).toThrow();
  });
});

describe("sendToConnection and broadcastToChannel", () => {
  it("sends JSON to all paginated CONN# rows and deletes stale 410 Gone sockets", async () => {
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({
        Items: [{ SK: "CONN#c1=" }],
        LastEvaluatedKey: { PK: "CHAN#ch-1", SK: "CONN#c1=" },
      })
      .resolvesOnce({
        Items: [{ SK: "CONN#c2=" }, { SK: "CONN#c3=" }],
      });
    ddbMock.on(TransactWriteCommand).resolves({});

    const gone = Object.assign(new Error("gone"), {
      name: "GoneException",
      $metadata: { httpStatusCode: 410 },
    });
    apigwMock
      .on(PostToConnectionCommand, { ConnectionId: "c1=" })
      .resolves({})
      .on(PostToConnectionCommand, { ConnectionId: "c2=" })
      .rejects(gone)
      .on(PostToConnectionCommand, { ConnectionId: "c3=" })
      .rejects(new Error("transient"));

    const result = await broadcastToChannel(
      "https://api.example/prod",
      "ch-1",
      { action: "PLAY" },
    );
    expect(result).toEqual({ sent: 1, cleaned: 1 });
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(2);

    const txItems =
      ddbMock.commandCalls(TransactWriteCommand)[0]?.args[0].input
        .TransactItems ?? [];
    expect(txItems).toEqual([
      {
        Delete: {
          TableName: "SangamTable",
          Key: { PK: "CHAN#ch-1", SK: "CONN#c2=" },
        },
      },
      {
        Delete: {
          TableName: "SangamTable",
          Key: { PK: "CONN#c2=", SK: "META" },
        },
      },
    ]);
  });

  it("handles HTTP 410 status without GoneException name", async () => {
    ddbMock.on(TransactWriteCommand).resolves({});
    apigwMock.on(PostToConnectionCommand).rejects(
      Object.assign(new Error("gone"), {
        $metadata: { httpStatusCode: 410 },
      }),
    );

    const ok = await sendToConnection(
      "https://api.example/prod",
      "c9=",
      { ok: true },
      "ch-1",
    );
    expect(ok).toBe(false);
    expect(ddbMock.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });
});

describe("parseWsBody", () => {
  it("parses valid JSON and base64 JSON bodies", () => {
    expect(parseWsBody({ body: '{"action":"QUEUE_CLEAR"}' })).toEqual({
      ok: true,
      data: { action: "QUEUE_CLEAR" },
    });
    const b64 = Buffer.from('{"action":"QUEUE_CLEAR"}').toString("base64");
    expect(parseWsBody({ body: b64, isBase64Encoded: true })).toEqual({
      ok: true,
      data: { action: "QUEUE_CLEAR" },
    });
  });

  it("rejects oversized, non-string, invalid base64, invalid UTF-8, and bad JSON", () => {
    expect(parseWsBody({ body: " ".repeat(4097) })).toEqual({
      ok: false,
      statusCode: 400,
    });
    expect(parseWsBody({ body: 123 as unknown as string })).toEqual({
      ok: false,
      statusCode: 400,
    });
    expect(parseWsBody({ body: "!!!bad!!!", isBase64Encoded: true })).toEqual({
      ok: false,
      statusCode: 400,
    });
    const badUtf8 = Buffer.from([0x7b, 0xff, 0x7d]).toString("base64");
    expect(parseWsBody({ body: badUtf8, isBase64Encoded: true })).toEqual({
      ok: false,
      statusCode: 400,
    });
    expect(parseWsBody({ body: "{bad" })).toEqual({
      ok: false,
      statusCode: 400,
    });
  });
});

describe("loadWsSession", () => {
  it("returns 400 on bad connectionId, 401 on missing CONN#, 404 on missing CHAN#, 500 on corrupt role", async () => {
    expect(
      await loadWsSession({ requestContext: { connectionId: "bad#id" } }),
    ).toMatchObject({ ok: false, statusCode: 400 });

    ddbMock.on(GetCommand).resolves({ Item: undefined });
    expect(
      await loadWsSession({ requestContext: { connectionId: "c1=" } }),
    ).toMatchObject({ ok: false, statusCode: 401 });

    const validExpiry = Math.floor(Date.now() / 1000) + 3600;
    ddbMock
      .on(GetCommand, { Key: { PK: "CONN#c1=", SK: "META" } })
      .resolves({
        Item: {
          channelId: "ch-1",
          userId: "u-1",
          role: "VIEWER",
          expiresAt: validExpiry,
        },
      })
      .on(GetCommand, { Key: { PK: "CHAN#ch-1", SK: "META" } })
      .resolves({ Item: undefined });
    expect(
      await loadWsSession({ requestContext: { connectionId: "c1=" } }),
    ).toMatchObject({ ok: false, statusCode: 404 });

    ddbMock.on(GetCommand, { Key: { PK: "CONN#c1=", SK: "META" } }).resolves({
      Item: {
        channelId: "ch-1",
        userId: "u-1",
        role: "SUPERADMIN",
        expiresAt: validExpiry,
      },
    });
    expect(
      await loadWsSession({ requestContext: { connectionId: "c1=" } }),
    ).toMatchObject({ ok: false, statusCode: 500 });
  });
});

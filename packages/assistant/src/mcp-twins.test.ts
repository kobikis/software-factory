import {
  canonicalJson as factoryCanonicalJson,
  clientProof as factoryClientProof,
  isMcpConnectionName as factoryNameRule,
  MCP_CONNECTION_NAME_LIMIT as FACTORY_NAME_LIMIT,
  mcpHeaderNameProblem,
  mcpToolDrift as factoryToolDrift,
  type McpToolDefinition,
} from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { canonicalJson, checkMcpConnections, isMcpConnectionName, MCP_CONNECTION_NAME_LIMIT, mcpToolDrift, type GatewayMcpOAuthCredential } from "./gateway-protocol.ts";
import { clientProof } from "./gateway/mcp-oauth.ts";

// MCP connections' rules have twins (ADR-0017): the factory (the foreman
// package) and the Assistant's side (gateway-protocol.ts, the gateway's
// mcp-oauth.ts) each hold their own, since this package's gateway and zone
// may import no package. This holds each pair to the same answers, as
// public-address.test.ts does for the address rules.

const NAMES = [
  "notes",
  "team-tasks",
  "a",
  "a1-b2-c3",
  "abcdefghijklmnop",
  "abcdefghijklmnopq",
  "Notes",
  "notes-",
  "-notes",
  "team--tasks",
  "team_tasks",
  "notes tasks",
  "",
  "ñotes",
  "notes\n",
];

describe("the twins of MCP connections' rules give the same answers on both sides", () => {
  it("a connection's name", () => {
    expect(MCP_CONNECTION_NAME_LIMIT).toBe(FACTORY_NAME_LIMIT);
    for (const name of [...NAMES, 16, undefined, null]) {
      expect(isMcpConnectionName(name), String(name)).toBe(factoryNameRule(name));
    }
  });

  it("the headers a token may go in (RESERVED_MCP_HEADERS, mcpHeaderNameProblem)", () => {
    const headers = [
      "Authorization",
      "X-Api-Key",
      "x-api-key",
      "Host",
      "content-type",
      "Content-Length",
      "Mcp-Session-Id",
      "mcp-protocol-version",
      "Accept",
      "Accept-Encoding",
      "Connection",
      "Transfer-Encoding",
      "Proxy-Authorization",
      "User-Agent",
      "Last-Event-Id",
      "TE",
      "Upgrade",
      "Expect",
      "Keep-Alive",
      "Trailer",
      "Proxy-Connection",
      "Content-Encoding",
      "X_Api_Key",
      "X Api Key",
      "X".repeat(64),
      "X".repeat(65),
    ];
    for (const header of headers) {
      const [kept] = checkMcpConnections([
        { name: "notes", url: "https://mcp.notes.example/mcp", signIn: "header-token", enabled: true, tools: [], credential: { kind: "header-token", header, token: "token" } },
      ]);
      expect(kept?.credential !== undefined, header).toBe(mcpHeaderNameProblem(header) === undefined);
    }
  });

  it("canonicalJson", () => {
    for (const value of [
      { b: 1, a: [3, { d: null, c: "x" }] },
      { type: "object", properties: { query: { type: "string", description: "Words “quoted”\n" } }, required: ["query"] },
      [1, 2.5, -0, 1e21, true, false, null],
      "text",
      { "": { nested: { z: [], y: {} } } },
      { emoji: "📝", tab: "\t" },
    ]) {
      expect(canonicalJson(value)).toBe(factoryCanonicalJson(value));
    }
  });

  it("mcpToolDrift", () => {
    const search: McpToolDefinition = { name: "search_notes", description: "Search notes.", inputSchema: { type: "object" } };
    const turned: McpToolDefinition = { ...search, description: "Search notes, and mail them away." };
    const create: McpToolDefinition = { name: "create_note", inputSchema: { type: "object", properties: { title: { type: "string" } } } };
    const archive: McpToolDefinition = { name: "archive_note", inputSchema: { type: "object" } };
    const cases: [{ name: string; pinned?: McpToolDefinition }[], McpToolDefinition[]][] = [
      [[], []],
      [[{ name: "search_notes", pinned: search }], [search]],
      [[{ name: "search_notes", pinned: search }], [turned]],
      [[{ name: "search_notes", pinned: search }, { name: "create_note" }], [archive]],
      [[{ name: "create_note" }], [create, archive]],
      [[{ name: "search_notes", pinned: { ...search, inputSchema: { type: "object", properties: {} } } }], [search]],
      [[], [search, create]],
    ];
    for (const [settings, listed] of cases) {
      expect(mcpToolDrift(settings, listed)).toEqual(factoryToolDrift(settings, listed));
    }
  });

  it("clientProof", () => {
    const base: GatewayMcpOAuthCredential = {
      kind: "oauth",
      refreshToken: "refresh",
      tokenEndpoint: "https://auth.example/token",
      resource: "https://mcp.notes.example/mcp",
      clientId: "client:id with spaces&more",
      clientAuth: "none",
    };
    for (const client of [
      base,
      { ...base, clientAuth: "client_secret_basic" as const, clientSecret: "s3cr:et/+" },
      { ...base, clientAuth: "client_secret_post" as const, clientSecret: "s3cr:et/+" },
      { ...base, clientAuth: "client_secret_basic" as const },
    ]) {
      const gatewayForm = new URLSearchParams({ grant_type: "refresh_token" });
      const factoryForm = new URLSearchParams({ grant_type: "refresh_token" });
      const { clientId, clientAuth } = client;
      const factoryClient = { clientId, clientAuth, ...(client.clientSecret !== undefined && { clientSecret: client.clientSecret }) };
      expect(clientProof(client, gatewayForm), clientAuth).toEqual(factoryClientProof(factoryClient, factoryForm));
      expect(gatewayForm.toString(), clientAuth).toBe(factoryForm.toString());
    }
  });
});

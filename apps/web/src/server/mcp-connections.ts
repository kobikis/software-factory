import { fakeMcpServerFor, type FakeMcpServer } from "@software-factory/assistant/fake-mcp";
import type { HostResolver } from "@software-factory/foreman";
import { lookup } from "node:dns/promises";
import type { Env } from "./connection-changes";
import { fakeMcpOn } from "./fake-mcp-flag";

export { fakeMcpOn };

/**
 * MCP connections on the factory's server (ADR-0017): the DNS the Foreman
 * checks a connection's URL with when the owner saves it, and the test-only
 * fake MCP server (FACTORY_FAKE_MCP=1) the end-to-end tests add as a
 * connection. The factory itself never connects to an MCP server: the
 * Assistant gateway does.
 */

/** A public address the fake's DNS gives every name, so the address rules pass and nothing is looked up. */
const FAKE_ADDRESS = "93.184.215.14";

/** DNS for the Foreman's check: the system's, or with the fake MCP server, a made-up one that looks nothing up. */
export function mcpHostResolver(env: Env = process.env): HostResolver {
  if (fakeMcpOn(env)) return { resolve: async () => [FAKE_ADDRESS] };
  return { resolve: async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address) };
}

/**
 * The env the Assistant gateway is launched from, as far as MCP goes:
 * ASSISTANT_MCP_TEST_BASE points the gateway at the test-only fake MCP
 * server, so it is dropped unless the factory runs with that fake: a stray
 * value in the env file can't send a connection anywhere but its own server.
 */
export function mcpLaunchEnv(env: Env): Env {
  const { ASSISTANT_MCP_TEST_BASE: base, ...rest } = env;
  return fakeMcpOn(env) && base !== undefined ? { ...rest, ASSISTANT_MCP_TEST_BASE: base } : rest;
}

const holder = globalThis as typeof globalThis & { __softwareFactoryFakeMcp?: Map<string, FakeMcpServer> };

/**
 * The test-only fake MCP server for one host name: one per host, per
 * process. On Google's Gmail and Calendar hosts it is Gmail- and
 * Calendar-shaped, with a little made-up mail and a meeting (spec #225).
 */
export function getFakeMcp(host: string): FakeMcpServer {
  holder.__softwareFactoryFakeMcp ??= new Map();
  let server = holder.__softwareFactoryFakeMcp.get(host);
  if (server === undefined) {
    server = fakeMcpServerFor(host);
    holder.__softwareFactoryFakeMcp.set(host, server);
  }
  return server;
}

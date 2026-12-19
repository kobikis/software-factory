import { httpsMcpTransport, type McpTransport } from "@software-factory/foreman";
import { FakeMcpServers } from "@software-factory/foreman/fakes";
import { fakeMcpOn } from "./fake-mcp-flag";

export { fakeMcpOn };

/**
 * MCP connections on the factory's server (ADR-0023): how the Foreman's MCP
 * client reaches MCP servers. HTTPS with the system's DNS; or, with the
 * test-only FACTORY_FAKE_MCP=1, fake MCP servers in this process, one per
 * host, every name resolving to a made-up public address.
 */

const holder = globalThis as typeof globalThis & { __softwareFactoryFakeMcp?: FakeMcpServers };

/** The test-only fake MCP servers: one set per process, on globalThis like the Foreman. */
export function getFakeMcpServers(): FakeMcpServers {
  holder.__softwareFactoryFakeMcp ??= new FakeMcpServers({ resolveAll: true });
  return holder.__softwareFactoryFakeMcp;
}

/** The Foreman's McpTransport port, as the env says. */
export function mcpTransportFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): McpTransport {
  return fakeMcpOn(env) ? getFakeMcpServers() : httpsMcpTransport;
}

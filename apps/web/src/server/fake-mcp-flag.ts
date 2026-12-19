/**
 * Whether test-only fake MCP servers stand in for every MCP connection's
 * server (FACTORY_FAKE_MCP=1), for the end-to-end tests: made-up DNS and a
 * fake server per host, which `/api/fake-mcp/<host>` changes. The one place
 * that reads the flag.
 */
export function fakeMcpOn(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.FACTORY_FAKE_MCP === "1";
}

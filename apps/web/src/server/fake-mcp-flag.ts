/**
 * Whether the test-only fake MCP server stands in for every MCP connection's
 * server (FACTORY_FAKE_MCP=1): the DNS the factory checks a connection's URL
 * with, and the server the Assistant gateway lists, for the end-to-end
 * tests. The one place that reads the flag.
 */
export function fakeMcpOn(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.FACTORY_FAKE_MCP === "1";
}

/**
 * What a sealed sandbox gateway (a Benchmark's) refuses on top of any other:
 * every way a sandbox could look up the finished change its task was made
 * from. The Target Repos are public, so that is GitHub, whatever the
 * allowlist says, and anything Anthropic's servers would search for or fetch.
 */

/** GitHub's own domains, each with every subdomain: git, the API, Pages, packages, raw files, archives and release downloads. */
const GITHUB_DOMAINS = ["github.com", "githubusercontent.com", "githubassets.com", "githubapp.com", "github.io", "github.dev", "ghcr.io", "git.io"];

export function isGitHubHost(host: string): boolean {
  const name = host.toLowerCase();
  return GITHUB_DOMAINS.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

/**
 * Whether Anthropic's API is asked for one of the few things Claude Code
 * needs to work. The rest stays shut: batches (requests inside a request),
 * files, agents and sessions that Anthropic runs with web tools of their own,
 * and the account's own MCP connectors.
 */
export function isClaudeCodeCall(method: string, path: string): boolean {
  const pathname = path.split("?", 1)[0]!;
  if (method === "POST") return pathname === "/v1/messages" || pathname === "/v1/messages/count_tokens";
  return (method === "GET" || method === "HEAD") && /^\/v1\/models(\/[A-Za-z0-9_-]+)?$/.test(pathname);
}

/** Fields that hold a JSON schema, or examples of a tool's input: the repo's or the tool's words, which Anthropic only reads. */
const ONLY_READ = new Set(["input_schema", "input_examples", "output_config", "output_format"]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One of the agent's own tools, which run in its sandbox: no `type`, or `custom`. Every tool Anthropic defines has another. */
const isOwnTool = (tool: unknown) => isObject(tool) && (tool.type === undefined || tool.type === "custom");

/**
 * Why a Messages request could have Anthropic's servers look something up, or
 * undefined. Web search and fetch come in several versions, inside code
 * execution, behind an MCP connector, for a fallback model, and (since
 * tools can change mid-conversation) in a later message, so it reads the
 * whole request, all but what a tool was called with and what is only read:
 * - every `tools` list, wherever it is, holds the agent's own tools only, and
 *   so does every `tool_addition` (or a reference to one of them);
 * - there is no `mcp_servers`;
 * - no image or document is given by URL, which Anthropic would fetch.
 */
export function looksThingsUp(value: unknown): string | undefined {
  if (Array.isArray(value)) return firstOf(value, looksThingsUp);
  if (!isObject(value)) return undefined;
  if (Object.hasOwn(value, "mcp_servers")) return "MCP servers are refused";
  if (Object.hasOwn(value, "tools") && !(Array.isArray(value.tools) && value.tools.every(isOwnTool))) return "server tools are refused";
  if (value.type === "tool_addition" && !isOwnTool(value.tool) && !(isObject(value.tool) && value.tool.type === "tool_reference")) return "server tools are refused";
  if (isObject(value.source) && (value.source.type === "url" || Object.hasOwn(value.source, "url"))) return "images and documents by URL are refused";
  const calls = typeof value.type === "string" && value.type.endsWith("tool_use");
  return firstOf(Object.entries(value), ([field, inner]) => (ONLY_READ.has(field) || (calls && field === "input") ? undefined : looksThingsUp(inner)));
}

function firstOf<T>(values: readonly T[], why: (value: T) => string | undefined): string | undefined {
  for (const value of values) {
    const found = why(value);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The most of a tunnel's first bytes read to find the host its TLS asks for. */
const MAX_CLIENT_HELLO = 64 * 1024;

/**
 * The host a TLS client asks for (its ClientHello's server name), from a
 * tunnel's first bytes: `undefined` while more bytes are needed, `null` when
 * they name none or aren't TLS. A registry behind a CDN shares its addresses
 * with other sites, GitHub's downloads among them, so the tunnel's own host
 * name doesn't say which one the client then asks for.
 */
export function tlsServerName(bytes: Buffer): string | null | undefined {
  try {
    const hello = clientHello(bytes);
    if (hello === undefined) return bytes.length >= MAX_CLIENT_HELLO ? null : undefined;
    if (hello === null) return null;
    // After the version and random: the session id, cipher suites and compression methods, then the extensions.
    let at = 34;
    at += 1 + hello.readUInt8(at);
    at += 2 + hello.readUInt16BE(at);
    at += 1 + hello.readUInt8(at);
    const end = at + 2 + hello.readUInt16BE(at);
    at += 2;
    while (at < end) {
      const type = hello.readUInt16BE(at);
      const length = hello.readUInt16BE(at + 2);
      // server_name: a list's length, then one entry: its kind (0, a host name), its length and the name.
      if (type === 0) {
        if (hello.readUInt8(at + 6) !== 0) return null;
        const name = hello.subarray(at + 9, at + 9 + hello.readUInt16BE(at + 7));
        return name.length + 5 === length ? name.toString("latin1").toLowerCase() : null;
      }
      at += 4 + length;
    }
    return null;
  } catch {
    // It ends before what it says it holds.
    return null;
  }
}

/** The ClientHello's body, put together from as many TLS records as it takes; `undefined` while it isn't all there, `null` when it isn't one. */
function clientHello(bytes: Buffer): Buffer | null | undefined {
  const fragments: Buffer[] = [];
  let at = 0;
  for (;;) {
    if (at < bytes.length && bytes[at] !== 22) return null;
    if (bytes.length < at + 5) return undefined;
    const end = at + 5 + bytes.readUInt16BE(at + 3);
    if (bytes.length < end) return undefined;
    fragments.push(bytes.subarray(at + 5, end));
    at = end;
    const handshake = Buffer.concat(fragments);
    if (handshake.length < 4) continue;
    if (handshake[0] !== 1) return null;
    const length = handshake.readUIntBE(1, 3);
    if (handshake.length >= 4 + length) return handshake.subarray(4, 4 + length);
  }
}

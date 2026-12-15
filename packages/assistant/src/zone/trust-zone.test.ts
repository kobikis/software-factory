import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ZONE = fileURLToPath(new URL(".", import.meta.url));

const GATEWAY = join(ZONE, "..", "gateway");

/** Every module the Assistant's process code imports, by file. */
function zoneImports(): { file: string; specifier: string }[] {
  return importsOf([
    ...readdirSync(ZONE)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => join(ZONE, name)),
    join(ZONE, "..", "protocol.ts"),
  ]);
}

/** Every module the Assistant gateway's process code imports, by file. */
function gatewayImports(): { file: string; specifier: string }[] {
  return importsOf([
    ...readdirSync(GATEWAY)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => join(GATEWAY, name)),
    join(ZONE, "..", "gateway-protocol.ts"),
    join(ZONE, "..", "google-scopes.ts"),
    join(ZONE, "..", "web-fetch.ts"),
  ]);
}

describe("the Assistant gateway (ADR-0004, amendment)", () => {
  it("is a process of its own: it imports nothing of the factory or of the Assistant, only Node and the files they share", () => {
    const outside = gatewayImports()
      .map(({ specifier }) => specifier)
      .filter(
        (specifier) =>
          !specifier.startsWith("node:") &&
          ![
            "./gateway.ts",
            "./github-allow-list.ts",
            "./mcp-client.ts",
            "./mcp-google-reads.ts",
            "./mcp-oauth.ts",
            "./mcp-transport.ts",
            "./web-transport.ts",
            "../gateway-protocol.ts",
            "../google-scopes.ts",
            "../local-model.ts",
            "../web-fetch.ts",
          ].includes(specifier),
      );
    expect(outside).toEqual([]);
    expect(gatewayImports().map(({ specifier }) => specifier)).toEqual(expect.arrayContaining(["node:http", "./gateway.ts", "../gateway-protocol.ts"]));
  });

  it("starts no processes", () => {
    expect(gatewayImports().filter(({ specifier }) => specifier === "node:child_process")).toEqual([]);
  });

  it("reads web pages for the Assistant only through web-fetch.ts's checks, over its pinned transport", () => {
    const gateway = readFileSync(join(GATEWAY, "gateway.ts"), "utf8");
    expect(gateway).toContain("fetchPublicPage(url, { transport: options.web ?? pinnedWebTransport");
    // Only the transport resolves names and opens its own connections.
    const resolvers = gatewayImports().filter(({ specifier }) => ["node:dns", "node:dns/promises", "node:https"].includes(specifier));
    expect(new Set(resolvers.map(({ file }) => file.split("/").at(-1)))).toEqual(new Set(["web-transport.ts", "mcp-transport.ts"]));
  });

  it("reaches MCP connections only through its MCP client's address checks, over its pinned transport (ADR-0017)", () => {
    const gateway = readFileSync(join(GATEWAY, "gateway.ts"), "utf8");
    expect(gateway).toContain("options.mcp ?? (config.mcpTestBase === undefined ? pinnedMcpTransport");
    const client = readFileSync(join(GATEWAY, "mcp-client.ts"), "utf8");
    expect(client).toContain("const address = await checkedAddress(url, transport);");
    // The client itself opens nothing: only its transport does.
    expect(gatewayImports().filter(({ file, specifier }) => file.endsWith("mcp-client.ts") && specifier.startsWith("node:"))).toEqual([]);
  });
});

function importsOf(files: readonly string[]): { file: string; specifier: string }[] {
  return files.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?from\s+"([^"]+)"|import\(\s*"([^"]+)"\s*\)/g)].map(
      (match) => ({ file, specifier: (match[1] ?? match[2])! }),
    ),
  );
}

describe("the Assistant's trust zone (ADR-0004)", () => {
  it("imports nothing of the factory: no Foreman, Brain, Target Repo, tracker, agent runner or Slack", () => {
    const factory = zoneImports().filter(({ specifier }) => specifier.startsWith("@software-factory/"));
    expect(factory).toEqual([]);
  });

  it("has no way to run commands or open connections of its own: not even for web_fetch, which its gateway's /web route serves", () => {
    // zod only describes the Assistant's tool inputs.
    const allowed = new Set(["node:fs/promises", "node:path", "@anthropic-ai/claude-agent-sdk", "zod"]);
    const outside = zoneImports()
      .map(({ specifier }) => specifier)
      .filter((specifier) => !specifier.startsWith(".") && !allowed.has(specifier));
    expect(outside).toEqual([]);
    const main = readFileSync(join(ZONE, "main.ts"), "utf8");
    expect(main).toContain("gatewayWeb(globalThis.fetch as WebFetchFn, gateway.url, gateway.key)");
    expect(main).not.toMatch(/\brequest\(/);
  });

  it("reaches the network itself only through its gateway: the Google and GitHub connectors' read-only fetches, web_fetch, MCP tool calls, model-free mail and calendar reads and the local model's fetch", () => {
    const files = readdirSync(ZONE).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    const usesFetch = files.filter((name) => /globalThis\.fetch|(?<![\w.#])fetch\s*\(/.test(readFileSync(join(ZONE, name), "utf8")));
    expect(usesFetch).toEqual(["main.ts"]);
    const main = readFileSync(join(ZONE, "main.ts"), "utf8");
    expect(main).toContain("fetch: readOnlyFetch(globalThis.fetch as FetchFn, endpoints)");
    expect(main).toContain("fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, gateway.url)");
    expect(main).toContain("localModelFetch(globalThis.fetch as LocalModelFetchFn, localGateway.url)");
    // MCP tool calls go to the gateway's /mcp/<name> route only (ADR-0017): the zone is no MCP client.
    expect(main).toContain("gatewayMcp(globalThis.fetch as McpFetchFn, gateway.url, gateway.key)");
    // So do the heartbeat's, the digest's and the skip check's reads of mail and the calendar, on /mcp-reads/… (spec #225).
    expect(main).toContain("gatewayMcpReads(globalThis.fetch as McpFetchFn, gateway.url, gateway.key)");
    expect(main.match(/globalThis\.fetch/g)).toHaveLength(6);
  });

  it("knows nothing of its Assistant gateway's code, which holds its tokens: only the protocol they share", () => {
    const gateway = zoneImports().filter(({ specifier }) => specifier.includes("gateway/") || specifier.includes("factory/"));
    expect(gateway).toEqual([]);
    expect(zoneImports().map(({ specifier }) => specifier)).toContain("../gateway-protocol.ts");
  });

  it("reads none of the tokens the gateway holds from its env", () => {
    const main = readFileSync(join(ZONE, "main.ts"), "utf8");
    for (const variable of [
      "ASSISTANT_GOOGLE_CLIENT_ID",
      "ASSISTANT_GOOGLE_CLIENT_SECRET",
      "ASSISTANT_GOOGLE_REFRESH_TOKEN",
      "ASSISTANT_GOOGLE_API_BASE",
      "ASSISTANT_ANTHROPIC_API_KEY",
      "ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN",
    ]) {
      expect(main).not.toContain(`env.${variable}`);
    }
  });

  it("finds the imports it checks", () => {
    expect(zoneImports().map(({ specifier }) => specifier)).toEqual(
      expect.arrayContaining(["@anthropic-ai/claude-agent-sdk", "node:fs/promises", "./assistant.ts", "../protocol.ts"]),
    );
  });
});

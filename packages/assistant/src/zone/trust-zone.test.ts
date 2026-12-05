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
  ]);
}

describe("the Assistant gateway (ADR-0004, amendment)", () => {
  it("is a process of its own: it imports nothing of the factory or of the Assistant, only Node and the files they share", () => {
    const outside = gatewayImports()
      .map(({ specifier }) => specifier)
      .filter((specifier) => !specifier.startsWith("node:") && !["./gateway.ts", "./github-allow-list.ts", "../gateway-protocol.ts", "../google-scopes.ts", "../local-model.ts"].includes(specifier));
    expect(outside).toEqual([]);
    expect(gatewayImports().map(({ specifier }) => specifier)).toEqual(expect.arrayContaining(["node:http", "./gateway.ts", "../gateway-protocol.ts"]));
  });

  it("starts no processes", () => {
    expect(gatewayImports().filter(({ specifier }) => specifier === "node:child_process")).toEqual([]);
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

  it("has no way to run commands or open connections of its own, except main.ts's transport for web_fetch", () => {
    // zod only describes the Assistant's tool inputs.
    const allowed = new Set(["node:fs/promises", "node:path", "@anthropic-ai/claude-agent-sdk", "zod"]);
    // main.ts alone resolves names and opens connections, for web_fetch, which checks every address first (web-fetch.ts).
    const webTransport = new Set(["node:dns/promises", "node:http", "node:https"]);
    const outside = zoneImports()
      .filter(({ file, specifier }) => !(file.endsWith("/main.ts") && webTransport.has(specifier)))
      .map(({ specifier }) => specifier)
      .filter((specifier) => !specifier.startsWith(".") && !allowed.has(specifier));
    expect(outside).toEqual([]);
    const main = readFileSync(join(ZONE, "main.ts"), "utf8");
    expect(main).toContain("fetchPublicPage(url, { transport: pinnedWebTransport })");
    expect(main.match(/\brequest\(/g)).toHaveLength(1);
  });

  it("reaches the network itself only through the Google and GitHub connectors' read-only fetches and the local model's fetch to its gateway", () => {
    const files = readdirSync(ZONE).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    const usesFetch = files.filter((name) => /globalThis\.fetch|(?<![\w.#])fetch\s*\(/.test(readFileSync(join(ZONE, name), "utf8")));
    expect(usesFetch).toEqual(["main.ts"]);
    expect(readFileSync(join(ZONE, "main.ts"), "utf8")).toContain("fetch: readOnlyFetch(globalThis.fetch as FetchFn, endpoints)");
    expect(readFileSync(join(ZONE, "main.ts"), "utf8")).toContain("fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, gateway.url)");
    expect(readFileSync(join(ZONE, "main.ts"), "utf8")).toContain("localModelFetch(globalThis.fetch as LocalModelFetchFn, localGateway.url)");
    expect(readFileSync(join(ZONE, "main.ts"), "utf8").match(/globalThis\.fetch/g)).toHaveLength(3);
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

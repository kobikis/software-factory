import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ZONE = fileURLToPath(new URL(".", import.meta.url));

/** Every module the Assistant's process code imports, by file. */
function zoneImports(): { file: string; specifier: string }[] {
  const files = [
    ...readdirSync(ZONE)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => join(ZONE, name)),
    join(ZONE, "..", "protocol.ts"),
  ];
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

  it("has no way to run commands or open connections of its own; only the Agent SDK reaches out", () => {
    // zod only describes the Assistant's tool inputs.
    const allowed = new Set(["node:fs/promises", "node:path", "@anthropic-ai/claude-agent-sdk", "zod"]);
    const outside = zoneImports()
      .map(({ specifier }) => specifier)
      .filter((specifier) => !specifier.startsWith(".") && !allowed.has(specifier));
    expect(outside).toEqual([]);
  });

  it("reaches the network itself only through the Google connectors' read-only fetch", () => {
    const files = readdirSync(ZONE).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    const usesFetch = files.filter((name) => /globalThis\.fetch|(?<![\w.#])fetch\s*\(/.test(readFileSync(join(ZONE, name), "utf8")));
    expect(usesFetch).toEqual(["main.ts"]);
    expect(readFileSync(join(ZONE, "main.ts"), "utf8")).toContain("fetch: readOnlyFetch(globalThis.fetch as FetchFn)");
    expect(readFileSync(join(ZONE, "main.ts"), "utf8").match(/globalThis\.fetch/g)).toHaveLength(1);
  });

  it("finds the imports it checks", () => {
    expect(zoneImports().map(({ specifier }) => specifier)).toEqual(
      expect.arrayContaining(["@anthropic-ai/claude-agent-sdk", "node:fs/promises", "./assistant.ts", "../protocol.ts"]),
    );
  });
});

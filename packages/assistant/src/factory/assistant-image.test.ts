import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ASSISTANT_IMAGE, ASSISTANT_IMAGE_ENTRY } from "./assistant-container.ts";
import { ZONE_CODE_LABEL, zoneCode, zoneCodeFiles } from "./zone-code.ts";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO = resolve(PACKAGE, "..", "..");
const DOCKERFILE = readFileSync(join(PACKAGE, "Dockerfile"), "utf8");
const IGNORE = readFileSync(join(PACKAGE, "Dockerfile.dockerignore"), "utf8");
const MAKEFILE = readFileSync(join(REPO, "Makefile"), "utf8");

/** The Dockerfile's instructions, comments and blank lines left out. */
const instructions = DOCKERFILE.split("\n").filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));

/** Whether the build may see `path` (relative to the repo root), as the ignore file says: the last pattern that matches wins. */
function inBuild(path: string): boolean {
  let included = true;
  for (const raw of IGNORE.split("\n").map((line) => line.trim())) {
    if (raw === "" || raw.startsWith("#")) continue;
    const negated = raw.startsWith("!");
    const pattern = negated ? raw.slice(1) : raw;
    const source = pattern
      .split("/")
      .map((part) => (part === "**" ? "\u0000" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")))
      .join("/")
      .replace(/\u0000\//g, "(?:.*/)?");
    // A pattern matches the path itself, or a folder it is in.
    if (new RegExp(`^${source}(?:/.*)?$`).test(path)) included = negated;
  }
  return included;
}

/** Every file the Assistant's entry point imports, near or far, relative to the repo root; and the packages it imports. */
function zoneImports(): { files: string[]; packages: Set<string> } {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const queue = [join(PACKAGE, "src", "zone", "main.ts")];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const match of readFileSync(file, "utf8").matchAll(/(?:import|export)[^"';]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
      const specifier = (match[1] ?? match[2])!;
      if (specifier.startsWith(".")) queue.push(resolve(dirname(file), specifier));
      else packages.add(specifier);
    }
  }
  return { files: [...seen].map((file) => relative(REPO, file)), packages };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [relative(REPO, join(dir, entry.name))],
  );
}

describe("the Assistant's container image (make assistant-image)", () => {
  it("starts from a pinned base, the same in both stages", () => {
    const bases = instructions.filter((line) => line.startsWith("FROM "));

    expect(bases).toHaveLength(2);
    for (const base of bases) expect(base).toMatch(/^FROM node:\d+\.\d+\.\d+-bookworm-slim( AS \w+)?$/);
    expect(new Set(bases.map((base) => base.split(" ")[1]))).toEqual(new Set([bases[0]!.split(" ")[1]]));
  });

  it("installs nothing but the Assistant's runtime dependencies, from the lockfile, without install scripts: no git, no gh, no curl", () => {
    expect(instructions.join("\n")).not.toMatch(/apt-get|apk |curl|wget|\bgit\b|\bgh\b/);
    expect(instructions.filter((line) => /\bnpm (ci|install)\b/.test(line))).toEqual([
      "RUN npm install -g npm@11.21.3",
      "RUN npm ci --omit=dev --ignore-scripts --workspace=@software-factory/assistant --include-workspace-root=false \\",
    ]);
    // The factory's packages never go in: the zone doesn't import them.
    expect(DOCKERFILE).toContain("rm -rf node_modules/@software-factory");
  });

  it("keeps the repo's supply-chain guards", () => {
    expect(DOCKERFILE).toContain("# --- Supply-chain guards (README \"Supply-chain guards\") ---");
    expect(DOCKERFILE).toContain("COPY .npmrc /src/.npmrc");
    expect(DOCKERFILE).toContain("# --- End of supply-chain guards ---");
  });

  it("strips setuid and setgid bits, runs as a user that isn't root, and runs the Assistant's entry point", () => {
    const user = instructions.findIndex((line) => line.startsWith("USER "));
    const strip = instructions.findIndex((line) => line.includes("-perm /6000") && line.includes("chmod a-s"));

    expect(instructions[user]).toBe("USER node");
    expect(strip).toBeGreaterThan(instructions.findLastIndex((line) => line.startsWith("FROM ")));
    expect(strip).toBeLessThan(user);
    expect(instructions.at(-1)).toBe(`CMD ["node", "${ASSISTANT_IMAGE_ENTRY}"]`);
    expect(DOCKERFILE).not.toMatch(/^ENTRYPOINT/m);
  });

  it("copies in every file the Assistant's code imports, and has every package it imports among its dependencies", () => {
    const { files, packages } = zoneImports();
    const dependencies = Object.keys(JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")).dependencies as Record<string, string>);

    expect(files.filter((file) => !inBuild(file))).toEqual([]);
    for (const file of files) expect(file).toMatch(/^packages\/assistant\/src\//);
    for (const name of [...packages].filter((name) => !name.startsWith("node:"))) expect(dependencies).toContain(name);
    expect(`/app/${relative(REPO, join(PACKAGE, "src", "zone", "main.ts"))}`).toBe(ASSISTANT_IMAGE_ENTRY);
  });

  it("leaves out the factory's side, the gateway, the fakes, the tests and everything else in the repo", () => {
    const shipped = filesUnder(join(PACKAGE, "src")).filter(inBuild);

    expect(shipped.filter((file) => /\/(factory|gateway)\/|\/fake-|\.test\.ts$/.test(file))).toEqual([]);
    for (const outside of ["env", "README.md", "apps/web/src/server/foreman.ts", "packages/foreman/src/index.ts", "docs/adr/0004-assistant-trust-zone.md", ".git/config"]) {
      expect(inBuild(outside), outside).toBe(false);
    }
    for (const needed of ["package.json", "package-lock.json", ".npmrc", "packages/foreman/package.json", "apps/web/package.json"]) expect(inBuild(needed), needed).toBe(true);
  });

  it("is built by make assistant-image under the name the factory runs, from the repo root", () => {
    expect(MAKEFILE).toMatch(/^assistant-image: ## /m);
    expect(MAKEFILE).toContain(`ASSISTANT_IMAGE := ${ASSISTANT_IMAGE}`);
    expect(MAKEFILE).toContain(`DOCKER_BUILDKIT=1 docker build --label ${ZONE_CODE_LABEL}=$$code -t $(ASSISTANT_IMAGE) -f packages/assistant/Dockerfile .`);
  });
});

describe("which zone code the image holds (its label)", () => {
  /** A copy of the Assistant's package.json and src, to change one file of. */
  function copyOfPackage(): string {
    const copy = join(mkdtempSync(join(tmpdir(), "sf-zone-code-")), "assistant");
    mkdirSync(copy);
    cpSync(join(PACKAGE, "package.json"), join(copy, "package.json"));
    cpSync(join(PACKAGE, "src"), join(copy, "src"), { recursive: true });
    return copy;
  }

  it("is a hash of exactly the files the build copies in: the package.json, and the zone without the factory's side, the gateway, the fakes or the tests", () => {
    const inImage = ["packages/assistant/package.json", ...filesUnder(join(PACKAGE, "src")).filter(inBuild)].toSorted();

    expect(zoneCodeFiles(PACKAGE).map((file) => `packages/assistant/${file}`)).toEqual(inImage);
    expect(zoneCode(PACKAGE)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes with the zone's code or the package.json, and not with the factory's side or a test", () => {
    const copy = copyOfPackage();
    const before = zoneCode(copy);
    writeFileSync(join(copy, "src", "factory", "process-assistant.ts"), "// changed\n", { flag: "a" });
    writeFileSync(join(copy, "src", "zone", "notes.test.ts"), "// changed\n", { flag: "a" });
    expect(zoneCode(copy)).toBe(before);
    writeFileSync(join(copy, "src", "zone", "notes.ts"), "// changed\n", { flag: "a" });
    const changed = zoneCode(copy);
    expect(changed).not.toBe(before);
    writeFileSync(join(copy, "package.json"), "\n", { flag: "a" });
    expect(zoneCode(copy)).not.toBe(changed);
  });

  it("is what the build's script prints, so the factory compares like with like", () => {
    const printed = execFileSync(process.execPath, [join(REPO, "scripts", "assistant-zone-code.ts")], { cwd: REPO, encoding: "utf8" });

    expect(printed).toBe(`${zoneCode(PACKAGE)}\n`);
    expect(MAKEFILE).toContain("code=$$(node scripts/assistant-zone-code.ts)");
  });
});

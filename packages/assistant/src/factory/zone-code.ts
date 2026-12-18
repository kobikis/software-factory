import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Which zone code the Assistant's image holds (spec #253): `make assistant-image`
 * labels the image with `zoneCode()` (scripts/assistant-zone-code.ts prints it),
 * and the factory compares that label with `zoneCode()` of its own copy when the
 * container starts. One function for both, so they hash alike.
 */

/** The image label that holds it. */
export const ZONE_CODE_LABEL = "software-factory.assistant-code";

/** The Assistant's package folder (packages/assistant), from this module's own path. */
export function assistantPackageDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/**
 * Whether the image holds `path` (relative to the package's `src`, with `/`):
 * as Packages/assistant/Dockerfile.dockerignore says, never the factory's
 * side, the gateway, the fakes beside the zone or the tests.
 */
function inImage(path: string): boolean {
  return !/^(factory|gateway)\//.test(path) && !/^fake-[^/]*$/.test(path) && !path.endsWith(".test.ts");
}

/** The files the image holds of the package, relative to it with `/`, sorted: its package.json, then its code. */
export function zoneCodeFiles(packageDir: string = assistantPackageDir()): string[] {
  const src = join(packageDir, "src");
  const code = readdirSync(/* turbopackIgnore: true */ src, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(src.length + 1).split(sep).join("/"))
    .filter(inImage)
    .map((path) => `src/${path}`);
  return ["package.json", ...code].toSorted();
}

/** A SHA-256 of the image's files of the package, each by its path and contents: the same files, the same hash. */
export function zoneCode(packageDir: string = assistantPackageDir()): string {
  const hash = createHash("sha256");
  for (const file of zoneCodeFiles(packageDir)) {
    const contents = readFileSync(/* turbopackIgnore: true */ join(packageDir, file));
    hash.update(`${file}\0${createHash("sha256").update(contents).digest("hex")}\n`);
  }
  return hash.digest("hex");
}

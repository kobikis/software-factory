import type { EvidenceFile } from "./ports/index.ts";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  webm: "video/webm",
  mp4: "video/mp4",
  json: "application/json",
  html: "text/html",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  ts: "text/plain",
  mts: "text/plain",
  sh: "text/plain",
  py: "text/plain",
  har: "application/json",
  xml: "application/xml",
  zip: "application/zip",
};

/** An evidence file's media type, from its extension. Unknown kinds are served as plain bytes. */
export function evidenceContentType(path: string): string {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  return (extension !== undefined && CONTENT_TYPES[extension]) || "application/octet-stream";
}

/** True for a media type a browser can show inline as an image. */
export function isImageEvidence(file: Pick<EvidenceFile, "contentType">): boolean {
  return file.contentType.startsWith("image/");
}

/**
 * The folders and file name of a path inside a Run's evidence folder, or
 * undefined if it would leave the folder: absolute, empty, or with `.` or
 * `..` segments. Every EvidenceStore checks paths with it.
 */
export function evidencePathSegments(path: string): readonly string[] | undefined {
  if (path === "" || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return undefined;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return undefined;
  return segments;
}

/** True when the run id can name one folder. */
export function isEvidenceRunId(runId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId) && !runId.includes("..");
}

/**
 * Splits a Verifier Run's evidence by what it is about: the files in a
 * scenario's folder (`H1/…`) belong to that scenario, and the rest (booting,
 * the app's log) to the round.
 */
export function evidenceByScenario(
  files: readonly EvidenceFile[],
  scenarioIds: readonly string[],
): { readonly byScenario: ReadonlyMap<string, readonly EvidenceFile[]>; readonly rest: readonly EvidenceFile[] } {
  const byScenario = new Map<string, EvidenceFile[]>();
  const rest: EvidenceFile[] = [];
  for (const file of files) {
    const folder = file.path.split("/")[0]!;
    if (file.path.includes("/") && scenarioIds.includes(folder)) byScenario.set(folder, [...(byScenario.get(folder) ?? []), file]);
    else rest.push(file);
  }
  return { byScenario, rest };
}

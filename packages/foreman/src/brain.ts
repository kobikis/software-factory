import type { BrainChange, BrainPage } from "./ports/index.ts";

/**
 * The Brain's layout (ADR-0003). Each fact lives in one place: decisions about
 * a single codebase stay in that Target Repo, live Ticket state stays in the
 * tracker, and the Brain links to both.
 */
export const BRAIN_PATHS = {
  index: "index.md",
  decisions: "decisions",
  repos: "repos",
  dossiers: "dossiers",
  preferences: "preferences.md",
  /** Holdout Scenarios, which only the Verifier reads (ADR-0006). */
  holdout: "holdout",
  /** The Benchmark's tasks, with their hidden tests, and its results. Only the owner reads it (ADR-0006). */
  benchmark: "benchmark",
  lessons: "lessons",
  /**
   * The Skill Library: each Factory skill's files under
   * `skills/factory/<name>/`, and its manifest at `skills/factory/<name>.json`.
   * Only the owner writes it; Runs read it read-only.
   */
  skills: "skills",
} as const;

/** The pages a new Brain starts with. */
export const BRAIN_SKELETON: readonly BrainPage[] = [
  {
    path: BRAIN_PATHS.index,
    content: [
      "# Brain",
      "",
      "What the factory knows across Orders. Each fact lives in exactly one place; everything else links to it.",
      "",
      "- [Decisions](decisions/index.md): cross-repo decisions, one page each.",
      "- [Target Repos](repos/index.md): one page per Target Repo, linking to its own glossary and ADRs.",
      "- [Dossiers](dossiers/index.md): the record of each Order, starting with its grilling transcript.",
      "- [Preferences](preferences.md): how the owner likes to work.",
      "- [Lessons](lessons/index.md): what Orders taught the factory, one page each.",
      "",
    ].join("\n"),
  },
  {
    path: `${BRAIN_PATHS.decisions}/index.md`,
    content: [
      "# Decisions",
      "",
      "Decisions that span Target Repos, one page each (`NNNN-short-title.md`). A decision about one codebase belongs in that repo's `docs/adr/`, not here.",
      "A decision is never edited once accepted; a correction is a new decision that points back to the old one.",
      "",
    ].join("\n"),
  },
  {
    path: `${BRAIN_PATHS.repos}/index.md`,
    content: [
      "# Target Repos",
      "",
      "One page per Target Repo (`owner/name.md`), listing its Dossiers and linking to the repo's own `GLOSSARY.md` and `docs/adr/`.",
      "",
    ].join("\n"),
  },
  {
    path: `${BRAIN_PATHS.dossiers}/index.md`,
    content: [
      "# Dossiers",
      "",
      "One page per Order (`YYYY-MM-DD-request-id.md`). The Foreman writes it when the spec Gate is approved,",
      "starting with the verbatim grilling transcript and a link to the spec. A closed Dossier never changes.",
      "",
    ].join("\n"),
  },
  {
    path: `${BRAIN_PATHS.lessons}/index.md`,
    content: [
      "# Lessons",
      "",
      "What Orders taught the factory, one page each (`YYYY-MM-DD-short-title.md`). New lessons wait in the Inbox for the owner's approval.",
      "",
    ].join("\n"),
  },
  {
    path: BRAIN_PATHS.preferences,
    content: [
      "# Preferences",
      "",
      "How the owner likes to work. Changes wait in the Inbox for the owner's approval.",
      "",
    ].join("\n"),
  },
];

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A page path the Brain accepts: relative, `/`-separated, no dot-folders or `..`, ending in `.md`. */
export function isBrainPagePath(path: unknown): boolean {
  return typeof path === "string" && path.endsWith(".md") && isBrainFolder(path) && path !== "";
}

/** A folder the Brain can list: "" for the whole Brain, or a relative path like `repos/kobikis`. */
export function isBrainFolder(dir: unknown): boolean {
  if (typeof dir !== "string") return false;
  const trimmed = dir.endsWith("/") ? dir.slice(0, -1) : dir;
  return trimmed === "" || trimmed.split("/").every((segment) => SEGMENT.test(segment));
}

/** Throws unless the path is a page path the Brain accepts. Every store calls it. */
export function assertBrainPagePath(path: unknown): asserts path is string {
  if (!isBrainPagePath(path)) throw new Error(`Not a Brain page path: ${JSON.stringify(path)}`);
}

/** Throws unless the folder is one the Brain can list. Returns it without a trailing slash. */
export function brainFolder(dir: unknown): string {
  if (typeof dir !== "string" || !isBrainFolder(dir)) throw new Error(`Not a Brain folder: ${JSON.stringify(dir)}`);
  return dir.endsWith("/") ? dir.slice(0, -1) : dir;
}

/**
 * One folder or file name inside the Skill Library: like a page's, but it may
 * start with `_` (a Skill's `__init__.py`). Never a dot-file or `..`.
 */
const FILE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._+@-]*$/;

/** A Skill Library file path the Brain accepts: inside `skills/`, relative, `/`-separated, no dot-files or `..`. Any extension. */
export function isBrainFilePath(path: unknown): boolean {
  if (typeof path !== "string" || !path.startsWith(`${BRAIN_PATHS.skills}/`)) return false;
  return isSkillFilePath(path.slice(BRAIN_PATHS.skills.length + 1));
}

/**
 * A path inside a Skill's folder (or the library's) that the Brain keeps:
 * relative, `/`-separated, no dot-files or `..`. The one rule for it, so
 * whatever writes a saved Skill to disk (a Run's sandbox)
 * accepts every file the library saved.
 */
export function isSkillFilePath(path: unknown): boolean {
  return typeof path === "string" && path.split("/").every((segment) => FILE_SEGMENT.test(segment));
}

/** Throws unless the path is a Skill Library file path the Brain accepts. Every store calls it. */
export function assertBrainFilePath(path: unknown): asserts path is string {
  if (!isBrainFilePath(path)) throw new Error(`Not a Skill Library file path: ${JSON.stringify(path)}`);
}

/** Throws unless the folder is `skills` or inside it. Returns it without a trailing slash. */
export function brainFileFolder(dir: unknown): string {
  const folder = typeof dir === "string" && dir.endsWith("/") ? dir.slice(0, -1) : dir;
  if (folder !== BRAIN_PATHS.skills && !isBrainFilePath(folder)) throw new Error(`Not a Skill Library folder: ${JSON.stringify(dir)}`);
  return folder as string;
}

/** True for the page of one lesson, which the owner may retire: directly in `lessons/`, and never its index. */
function isLessonPagePath(path: unknown): boolean {
  if (typeof path !== "string" || !isBrainPagePath(path)) return false;
  const [folder, file, ...rest] = path.split("/");
  return folder === BRAIN_PATHS.lessons && rest.length === 0 && file!.toLowerCase() !== "index.md";
}

/** Throws unless the path is one the Brain may delete: a Skill Library file, or a lesson's page. Any other page stays. */
function assertBrainRemovalPath(path: unknown): void {
  if (!isLessonPagePath(path)) assertBrainFilePath(path);
}

/** Throws unless the change has a message and only acceptable pages, files and deletions. Every store calls it before writing. */
export function assertBrainChange(change: BrainChange): void {
  if (typeof change.message !== "string" || change.message.trim() === "") {
    throw new Error("A Brain change needs a message.");
  }
  const files = change.files ?? [];
  const removed = change.remove ?? [];
  if (!Array.isArray(change.pages) || !Array.isArray(files) || !Array.isArray(removed) || change.pages.length + files.length + removed.length === 0) {
    throw new Error("A Brain change needs pages, files or deletions.");
  }
  for (const page of change.pages) {
    assertBrainPagePath(page.path);
    if (typeof page.content !== "string") throw new Error(`Page ${page.path} has no content.`);
  }
  for (const file of files) {
    assertBrainFilePath(file.path);
    if (!(file.bytes instanceof Uint8Array)) throw new Error(`File ${file.path} has no bytes.`);
  }
  for (const path of removed) assertBrainRemovalPath(path);
  const paths = [...change.pages.map((page) => page.path), ...files.map((file) => file.path), ...removed];
  if (new Set(paths).size !== paths.length) throw new Error("A Brain change writes or deletes each path once.");
}

/** The Brain's folders no agent may find or read. */
const HIDDEN_FOLDERS: readonly string[] = [BRAIN_PATHS.holdout, BRAIN_PATHS.benchmark];

/**
 * True for a Brain page no agent may find or read: Holdout Scenarios, which
 * only the Verifier sees, and only in its prompt (ADR-0006), and the
 * Benchmark's tasks and results, which no agent sees. The owner still reads
 * them in the Brain browser. On a Mac the file system finds the same page
 * whatever its path's letter case or Unicode form, so neither counts here.
 */
export function isHiddenFromAgents(path: string): boolean {
  const folder = path.normalize("NFKC").toLowerCase().split("/")[0]!;
  return HIDDEN_FOLDERS.includes(folder);
}

/** True if `path` is inside the folder `dir` (as returned by `brainFolder`). */
export function isInBrainFolder(path: string, dir: string): boolean {
  return dir === "" || path.startsWith(`${dir}/`);
}

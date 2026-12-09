import { createHash } from "node:crypto";
import { BRAIN_PATHS, isSkillFilePath } from "./brain.ts";
import { BUILT_IN_SKILLS, isBuiltInSkill, type BuiltInSkill } from "./built-in-skills.ts";
import { EVERYONE, LESSON_AUDIENCES, type LessonAudience } from "./lesson-tags.ts";
import { lineDiff, type DiffLine } from "./line-diff.ts";
import { SKILLS_PLUGIN } from "./skills.ts";
import type { BrainFile, BrainStore, GitHubSkillOrigin, SkillFile, SkillSource } from "./ports/index.ts";
import { unpackZip, uploadPath, uploadPathProblem } from "./skill-zip.ts";
import { shortSkillVersion, skillAudienceText } from "./skill-words.ts";

/**
 * The Skill Library (GLOSSARY): the Skills the owner has approved, each at a
 * fixed version, with who it is for and whether it is enabled. It lives in the
 * Brain: each Skill's files under `skills/<name>/` and its manifest at
 * `skills/<name>.json` (a Role-pack Built-in skill's Enable switch is a
 * manifest there too, under its own name, since names are unique across both). Only the
 * owner changes it, each action one Brain commit; both trust zones read it
 * read-only (ADR-0004). A new Skill comes from a SkillSource by link (GitHub)
 * or as an upload (a folder or a zip, unpacked here on the factory's side);
 * whatever the source, it goes through the same checks before it is saved.
 */
export interface SkillLibrary {
  /** The library as the owner sees it: its Skills by name, and the Built-in skills. */
  list(): Promise<SkillLibraryView>;
  /** Fetches a Skill and checks it without saving anything: what the review screen shows, or why it is refused. */
  review(origin: SkillOrigin): Promise<SkillReviewResult>;
  /**
   * Saves the Skill at the version the owner reviewed (`origin.commit`, or an
   * upload's `origin.hash`), disabled and for nobody: one Brain commit.
   */
  add(origin: SkillOrigin): Promise<SkillWriteResult>;
  /** Changes who a Skill is for, keeping whether it is enabled: one Brain commit. */
  aim(name: string, audience: unknown): Promise<SkillWriteResult>;
  /**
   * The Enable switch: turns a Skill on or off everywhere, keeping its version
   * and who it is for. One Brain commit. It works on a Role-pack Built-in
   * skill too, taking it out of (or putting it back in) the Implementers'
   * Role packs only; a process skill's switch is locked, and the refusal says why.
   */
  setEnabled(name: string, enabled: boolean): Promise<SkillSwitchResult>;
  /**
   * The Role-pack Built-in skills the owner disabled, by name: what
   * Implementers' Role packs leave out. The plugin stays installed, so a
   * process skill that calls on one still works.
   */
  disabledBuiltIns(): Promise<ReadonlySet<string>>;
  /**
   * Deletes a Skill's files and manifest in one Brain commit, so git keeps
   * them, and frees its name. It reaches no Run or Task that starts after.
   * Answers with the manifest it had.
   */
  remove(name: string): Promise<SkillWriteResult>;
  /**
   * Check for update (a GitHub Skill, with no `origin`: the newest commit of
   * the link it was added from) or Upload new version (an uploaded Skill, with
   * the upload): the new version checked as an added Skill is, and which files
   * change and how. Saves nothing.
   */
  checkUpdate(name: string, origin?: SkillOrigin): Promise<SkillUpdateCheck>;
  /**
   * Approve update: saves the version the owner checked (`origin.commit`, or
   * an upload's `origin.hash`) in one Brain commit, replacing the Skill's
   * files. It keeps whether the Skill is enabled and who it is for, except
   * that a version with scripts is taken off for the Assistant, which `note`
   * then says. The version before stays in git; it reaches no Run or Task
   * that starts after.
   */
  approveUpdate(name: string, origin: SkillOrigin): Promise<SkillUpdateResult>;
  /**
   * The enabled Skills a reader gets, by name: a factory Run by its audiences
   * (its kind, Roles and Lens, as `lessonReader` works them out), or the
   * Assistant, which never gets a Skill whose files would run code.
   */
  enabledFor(reader: SkillReader): Promise<readonly LibrarySkill[]>;
  /**
   * What a reader is handed when its Run or Task starts: the Skills
   * `enabledFor` gives it, each with every file as saved, read between the
   * owner's changes so each Skill's files are the version its manifest names.
   * Later changes reach only later Runs and Tasks.
   */
  deliver(reader: SkillReader): Promise<readonly DeliveredSkill[]>;
}

/** A Skill by name at one version: what a Run or Task records it started with. */
export interface SkillVersion {
  readonly name: string;
  readonly version: string;
}

/** A Skill as a Run or Task is handed it: its name, its version and every file, paths relative to its folder. */
export interface DeliveredSkill extends SkillVersion {
  readonly files: readonly SkillFile[];
}

/** Where the owner adds a Skill from: a GitHub link or an upload, and for saving the version the review showed. */
export type SkillOrigin = GitHubLinkOrigin | UploadOrigin;

export interface GitHubLinkOrigin {
  readonly kind: "github";
  readonly link: string;
  /** The commit the review showed. */
  readonly commit?: string;
}

/**
 * A Skill the owner uploads: a folder's files by their paths in it, or a zip.
 * Either holds exactly one `SKILL.md`, whose folder is the Skill.
 */
export type UploadOrigin = {
  readonly kind: "upload";
  /** The content hash the review showed. */
  readonly hash?: string;
} & ({ readonly files: readonly SkillFile[]; readonly zip?: undefined } | { readonly zip: Uint8Array; readonly files?: undefined });

/** Where an uploaded Skill came from: the owner's upload, known by the hash of its content. */
export interface UploadedSkillOrigin {
  readonly kind: "upload";
  /** The SHA-256 of the Skill's files, as `skillContentHash` works it out: its version. */
  readonly hash: string;
}

/** Where a Skill in the library came from. */
export type LibrarySkillSource = LibraryGitHubSource | UploadedSkillOrigin;

/** A GitHub Skill's source, with the link the owner added it from, which Check for update follows. */
export interface LibraryGitHubSource extends GitHubSkillOrigin {
  readonly link?: string;
}

/** A factory Run, by the audiences it belongs to, or the Assistant. */
export type SkillReader = { readonly audiences: readonly string[] } | "assistant";

/** Who a Skill is for: factory agents by audience (none is nobody), and the Assistant. */
export interface SkillAudience {
  readonly factory: readonly LessonAudience[];
  readonly assistant: boolean;
}

export interface SkillFileInfo {
  readonly path: string;
  readonly size: number;
  /** Flagged "runs code": a script extension, a shebang or an executable bit. */
  readonly runsCode: boolean;
}

/** What the review screen shows before a Skill is saved. */
export interface SkillReview {
  readonly name: string;
  readonly description: string;
  /** The commit it was read at, or an upload's content hash. */
  readonly version: string;
  readonly source: LibrarySkillSource;
  readonly files: readonly SkillFileInfo[];
  /** Whether any file would run code. */
  readonly runsCode: boolean;
  /** What is not saved: dot-files and dot-folders, and in an upload anything outside the Skill's folder. */
  readonly skipped: readonly string[];
}

/** A Skill in the library: its manifest. */
export interface LibrarySkill extends Omit<SkillReview, "skipped"> {
  readonly audience: SkillAudience;
  readonly enabled: boolean;
  /** When and why the manifest last changed. */
  readonly changed: { readonly at: string; readonly why: string };
}

/**
 * A Built-in skill as the owner sees it: a process skill is always enabled
 * and locked; a Role-pack skill has an Enable switch, and `changed` once the
 * owner has used it.
 */
export interface BuiltInSkillView extends BuiltInSkill {
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly changed?: { readonly at: string; readonly why: string };
}

export interface SkillLibraryView {
  readonly skills: readonly LibrarySkill[];
  readonly builtIns: readonly BuiltInSkillView[];
}

/** Why the library refused: `missing` when it has no Skill by that name. */
export interface SkillRefusal {
  readonly ok: false;
  readonly error: string;
  readonly missing?: true;
}

export type SkillReviewResult = { readonly ok: true; readonly review: SkillReview } | SkillRefusal;

/** A file that a new version of a Skill adds, removes or changes. */
export interface SkillFileChange {
  readonly path: string;
  readonly change: "added" | "removed" | "changed";
  /** Whether the file, as the new version has it (or the old one, if removed), would run code. */
  readonly runsCode: boolean;
  /** Line by line, for a text file; left out for a binary file or one too long to compare. */
  readonly lines?: readonly DiffLine[];
}

/** What Check for update or Upload new version shows before the owner approves. */
export interface SkillUpdate {
  readonly name: string;
  /** The version the library has. */
  readonly from: string;
  /** The new version, checked as an added Skill is: what Approve update saves. */
  readonly review: SkillReview;
  /** The files that differ, by path. */
  readonly changes: readonly SkillFileChange[];
  /** How many files are the same in both. */
  readonly unchanged: number;
  /** Whether the new version is the one the library has. */
  readonly upToDate: boolean;
  /** Set when approving would take the Skill off for the Assistant, saying why. */
  readonly assistantOff?: string;
}

export type SkillUpdateCheck = { readonly ok: true; readonly update: SkillUpdate } | SkillRefusal;
export type SkillUpdateResult = { readonly ok: true; readonly skill: LibrarySkill; readonly note?: string } | SkillRefusal;
export type SkillWriteResult = { readonly ok: true; readonly skill: LibrarySkill } | SkillRefusal;
/** What the Enable switch answers: the library Skill, or the Role-pack Built-in skill, as it now is. */
export type SkillSwitchResult = SkillWriteResult | { readonly ok: true; readonly builtIn: BuiltInSkillView };

/** How big a Skill may be, so the library stays small and reviewable. */
export const SKILL_LIMITS = { files: 200, bytes: 1024 * 1024 } as const;

/** The file every Skill has at its top. */
export const SKILL_ENTRY = "SKILL.md";

/** The longest name a Skill may have. */
const MAX_NAME = 64;
/**
 * A Skill's name: lowercase words joined by hyphens, which agents can call and
 * which names its folder. The Assistant's protocol, which imports nothing,
 * keeps a copy that a test holds to this one.
 */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether `name` is one a Skill in the library may have. */
export function isSkillName(name: unknown): name is string {
  return typeof name === "string" && SKILL_NAME.test(name) && name.length <= MAX_NAME;
}

/** Extensions of files a Skill would run. */
const SCRIPT_EXTENSIONS = new Set([
  "sh", "bash", "zsh", "fish", "ksh", "csh", "command",
  "py", "pyw", "rb", "pl", "pm", "php", "lua", "r", "tcl", "awk",
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
  "ps1", "psm1", "bat", "cmd", "vbs", "applescript", "scpt",
  "swift", "go", "rs", "java", "kt", "kts", "groovy", "scala",
  "jar", "exe", "dll", "so", "dylib", "wasm", "bin", "app",
]);

/**
 * Whether a file would run code: a script extension, a shebang or an
 * executable bit, or a SKILL.md that runs some as it loads: Claude Code runs
 * its inline !`command`s and ```! blocks when the Skill loads, and the hooks
 * its front matter declares while it is active.
 */
export function runsCode(file: SkillFile): boolean {
  const name = file.path.split("/").at(-1)!;
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (file.executable === true || SCRIPT_EXTENSIONS.has(extension) || hasShebang(file.bytes)) return true;
  return name === SKILL_ENTRY && skillRunsShell(new TextDecoder().decode(file.bytes));
}

/** Whether a file starts with a shebang (`#!`), asking to be run. */
export function hasShebang(bytes: Uint8Array): boolean {
  return bytes[0] === 0x23 && bytes[1] === 0x21;
}

/** Whether a SKILL.md's text runs shell commands as it loads (inline or a block), or declares hooks in its front matter. */
function skillRunsShell(text: string): boolean {
  const front = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? "";
  return /!`[^`\n]+`/.test(text) || /^\s*(?:```|~~~)\s*!/m.test(text) || /^hooks\s*:/m.test(front);
}

/** Why a Skill with these files is too big, or undefined. Sources check it before downloading anything. */
export function skillSizeProblem(files: readonly { readonly size: number }[]): string | undefined {
  if (files.length > SKILL_LIMITS.files) return `The Skill has ${files.length} files; a Skill may have at most ${SKILL_LIMITS.files}.`;
  const bytes = files.reduce((total, file) => total + file.size, 0);
  if (bytes > SKILL_LIMITS.bytes) return `The Skill is ${kilobytes(bytes)}; a Skill may be at most 1 MB.`;
  return undefined;
}

/** Whether a path inside a Skill is a dot-file or inside a dot-folder, which a Skill doesn't keep. */
export function isSkippedSkillPath(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

/**
 * The one folder holding a `SKILL.md` among a source's file paths, or why
 * there isn't exactly one, listing what was found. `where` names the link.
 */
export function findSkillFolder(paths: readonly string[], where: string): { ok: true; folder: string } | { ok: false; error: string } {
  const kept = paths.filter((path) => !isSkippedSkillPath(path));
  const entries = kept.filter((path) => path === SKILL_ENTRY || path.endsWith(`/${SKILL_ENTRY}`));
  if (entries.length === 0) {
    const found = kept.length === 0 ? "nothing" : pathList(kept);
    return { ok: false, error: `No ${SKILL_ENTRY} in ${where}. Found ${found}.` };
  }
  if (entries.length > 1) {
    return { ok: false, error: `Found several ${SKILL_ENTRY} files in ${where}: ${pathList(entries)}. Link to the folder of one of them.` };
  }
  const entry = entries[0]!;
  return { ok: true, folder: entry === SKILL_ENTRY ? "" : entry.slice(0, -`/${SKILL_ENTRY}`.length) };
}

/**
 * Splits a source's files at a folder ("" for the top): those inside it, with
 * paths made relative to it, and those outside it, as they were.
 */
export function splitAtFolder<T extends { readonly path: string }>(files: readonly T[], folder: string): { inside: T[]; outside: T[] } {
  const prefix = folder === "" ? "" : `${folder}/`;
  return {
    inside: files.filter((file) => file.path.startsWith(prefix)).map((file) => ({ ...file, path: file.path.slice(prefix.length) })),
    outside: files.filter((file) => !file.path.startsWith(prefix)),
  };
}

/** Paths as one line, the first `most` of them and how many more. */
function pathList(paths: readonly string[], most = 20): string {
  const shown = paths.slice(0, most).join(", ");
  return paths.length > most ? `${shown} and ${paths.length - most} more` : shown;
}

export interface SkillLibraryDeps {
  readonly brain: BrainStore;
  readonly source: SkillSource;
  readonly now: () => Date;
}

export function createSkillLibrary(deps: SkillLibraryDeps): SkillLibrary {
  const { brain, source } = deps;
  /** Writes run one at a time, so each reads the manifest the last one wrote. */
  let queue: Promise<unknown> = Promise.resolve();
  function serially<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  async function skills(): Promise<LibrarySkill[]> {
    const found: LibrarySkill[] = [];
    for (const path of await brain.listFiles(BRAIN_PATHS.skills)) {
      const name = /^skills\/([^/]+)\.json$/.exec(path)?.[1];
      if (name === undefined || isBuiltInSkill(name)) continue;
      const skill = await manifest(name);
      if (skill !== undefined) found.push(skill);
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function manifest(name: string): Promise<LibrarySkill | undefined> {
    if (!isSkillName(name) || isBuiltInSkill(name)) return undefined;
    const bytes = await brain.readFile(manifestPath(name));
    if (bytes === undefined) return undefined;
    try {
      return readManifest(name, JSON.parse(new TextDecoder().decode(bytes)));
    } catch (error) {
      console.error(`The Skill Library's manifest for ${name} can't be read; leaving it out.`, error);
      return undefined;
    }
  }

  /** Fetches or unpacks a Skill and checks it, or says why not. */
  async function fetchAndCheck(origin: SkillOrigin, updating?: string): Promise<{ ok: true; files: readonly SkillFile[]; review: SkillReview } | SkillRefusal> {
    if (origin?.kind === "upload") {
      const uploaded = unpackUpload(origin);
      if (!uploaded.ok) return uploaded;
      const source: UploadedSkillOrigin = { kind: "upload", hash: skillContentHash(uploaded.files) };
      const checked = await check(uploaded.files, source, source.hash, uploaded.outside, updating);
      return checked.ok ? { ok: true, files: uploaded.files, review: checked.review } : checked;
    }
    if (origin?.kind !== "github" || typeof origin.link !== "string" || origin.link.trim() === "") {
      return { ok: false, error: "Paste a GitHub link to a repo or a folder with a SKILL.md." };
    }
    if (origin.commit !== undefined && typeof origin.commit !== "string") return { ok: false, error: "The commit must be text." };
    const fetched = await source.fetch(origin.link.trim(), origin.commit);
    if (!fetched.ok) return fetched;
    const checked = await check(fetched.skill.files, fetched.skill.origin, fetched.skill.origin.commit, [], updating);
    return checked.ok ? { ok: true, files: fetched.skill.files, review: checked.review } : checked;
  }

  /** Checks a Skill's files: a new one's name must be free; `updating` names the Skill a new version is for, whose name it must keep. */
  async function check(
    all: readonly SkillFile[],
    origin: LibrarySkillSource,
    version: string,
    outside: readonly string[],
    updating?: string,
  ): Promise<SkillReviewResult> {
    const skipped = [...outside, ...all.filter((file) => isSkippedSkillPath(file.path)).map((file) => file.path)];
    const files = all.filter((file) => !isSkippedSkillPath(file.path)).sort(skillFileOrder);
    const size = skillSizeProblem(files.map((file) => ({ size: file.bytes.length })));
    if (size !== undefined) return { ok: false, error: size };
    const badPath = files.find((file) => !isSkillFilePath(file.path));
    if (badPath !== undefined) return { ok: false, error: `The file ${JSON.stringify(badPath.path)} has a name the library can't keep.` };
    const entry = files.find((file) => file.path === SKILL_ENTRY);
    if (entry === undefined) return { ok: false, error: `The Skill has no ${SKILL_ENTRY} at its top.` };
    const front = skillFrontMatter(new TextDecoder().decode(entry.bytes));
    if (!front.name) return { ok: false, error: `Its ${SKILL_ENTRY} has no name in its front matter.` };
    if (!front.description) return { ok: false, error: `Its ${SKILL_ENTRY} has no description in its front matter.` };
    if (!isSkillName(front.name)) {
      return { ok: false, error: `The name ${JSON.stringify(front.name)} isn't one agents can call: use lowercase letters, digits and hyphens, at most ${MAX_NAME}.` };
    }
    if (updating !== undefined && front.name !== updating) {
      return { ok: false, error: `The new version's ${SKILL_ENTRY} calls it ${front.name}, but a Skill keeps its name: add it as a new Skill instead.` };
    }
    const taken = updating === undefined ? await nameTaken(front.name) : undefined;
    if (taken !== undefined) return { ok: false, error: taken };
    const infos = files.map((file) => ({ path: file.path, size: file.bytes.length, runsCode: runsCode(file) }));
    return {
      ok: true,
      review: {
        name: front.name,
        description: front.description,
        version,
        source: origin,
        files: infos,
        runsCode: infos.some((file) => file.runsCode),
        skipped,
      },
    };
  }

  async function nameTaken(name: string): Promise<string | undefined> {
    if (isBuiltInSkill(name)) return `A Built-in skill is already called ${name}. Rename the Skill in its SKILL.md.`;
    if ((await brain.readFile(manifestPath(name))) !== undefined) {
      return `The library already has a Skill called ${name}. Remove it first, or rename this one in its SKILL.md.`;
    }
    return undefined;
  }

  /** Changes a library Skill's manifest in one Brain commit, or says why not. */
  function change(
    name: unknown,
    update: (skill: LibrarySkill) => { readonly skill: LibrarySkill; readonly message: string } | SkillRefusal,
  ): Promise<SkillWriteResult> {
    return serially(async () => {
      const skill = typeof name === "string" ? await manifest(name) : undefined;
      if (skill === undefined) return missing(name);
      const next = update(skill);
      if ("ok" in next) return next;
      await brain.commit({ message: next.message, pages: [], files: [manifestFile(next.skill)] });
      return { ok: true, skill: next.skill };
    });
  }

  const changed = (why: string) => ({ at: deps.now().toISOString(), why });

  /** Every Built-in skill as it is now: a Role-pack skill enabled unless its manifest says the owner disabled it. */
  async function builtIns(): Promise<BuiltInSkillView[]> {
    const views: BuiltInSkillView[] = [];
    for (const skill of BUILT_IN_SKILLS) views.push(skill.kind === "process" ? { ...skill, enabled: true, locked: true } : await rolePackView(skill));
    return views;
  }

  /** A Role-pack skill's view from its manifest. One that is missing or can't be read leaves the skill enabled, as it ships. */
  async function rolePackView(skill: BuiltInSkill): Promise<BuiltInSkillView> {
    const shipped: BuiltInSkillView = { ...skill, enabled: true, locked: false };
    const bytes = await brain.readFile(manifestPath(skill.name));
    if (bytes === undefined) return shipped;
    try {
      const raw = JSON.parse(new TextDecoder().decode(bytes)) as { name?: unknown; enabled?: unknown; changed?: { at?: unknown; why?: unknown } };
      if (raw.name !== skill.name) throw new Error(`its name is ${JSON.stringify(raw.name)}`);
      return {
        ...shipped,
        enabled: raw.enabled !== false,
        changed: { at: typeof raw.changed?.at === "string" ? raw.changed.at : "", why: typeof raw.changed?.why === "string" ? raw.changed.why : "" },
      };
    } catch (error) {
      console.error(`The Skill Library's manifest for the Built-in skill ${skill.name} can't be read; leaving it enabled.`, error);
      return shipped;
    }
  }

  /** The Enable switch on a Built-in skill: a Role-pack skill's manifest in one Brain commit, a process skill refused. */
  function switchBuiltIn(skill: BuiltInSkill, enabled: unknown): Promise<SkillSwitchResult> {
    return serially(async () => {
      if (skill.kind === "process") {
        return { ok: false, error: `${skill.name} is a process skill, so it can't be disabled. ${skill.why}` };
      }
      if (typeof enabled !== "boolean") return { ok: false, error: "Enabled must be true or false." };
      const view: BuiltInSkillView = { ...skill, enabled, locked: false, changed: changed(enabled ? "Enabled" : "Disabled") };
      const manifest = { name: skill.name, builtIn: true, enabled, changed: view.changed };
      const packs = `the ${skill.roles.join(" and ")} Implementers' Role packs`;
      await brain.commit({
        message: `${enabled ? "Enable" : "Disable"} Built-in skill ${skill.name} (from the sandbox image's ${SKILLS_PLUGIN} plugin): ${enabled ? `back in ${packs}` : `out of ${packs}`}`,
        pages: [],
        files: [{ path: manifestPath(skill.name), bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) }],
      });
      return { ok: true, builtIn: view };
    });
  }

  /** The enabled Skills aimed at a reader, by their manifests alone: for the Assistant, only those that say they run no code. */
  async function aimedAt(reader: SkillReader): Promise<LibrarySkill[]> {
    const enabled = (await skills()).filter((skill) => skill.enabled);
    if (reader === "assistant") return enabled.filter((skill) => skill.audience.assistant && !skill.runsCode);
    const audiences = new Set<string>([EVERYONE, ...reader.audiences]);
    return enabled.filter((skill) => skill.audience.factory.some((audience) => audiences.has(audience)));
  }

  /** The enabled Skills a reader gets (SkillLibrary.enabledFor): for the Assistant, checked file by file too. */
  async function enabledFor(reader: SkillReader): Promise<readonly LibrarySkill[]> {
    const aimed = await aimedAt(reader);
    if (reader !== "assistant") return aimed;
    const forAssistant: LibrarySkill[] = [];
    for (const skill of aimed) if (!(await savedFilesRunCode(skill.name))) forAssistant.push(skill);
    return forAssistant;
  }

  return {
    async list() {
      return { skills: await skills(), builtIns: await builtIns() };
    },

    async review(origin) {
      const checked = await fetchAndCheck(origin);
      return checked.ok ? { ok: true, review: checked.review } : checked;
    },

    async add(origin) {
      const uploaded = origin?.kind === "upload";
      const reviewed = reviewedVersion(origin);
      if (reviewed === undefined) {
        return { ok: false, error: `Review the Skill first: saving needs the ${uploaded ? "content hash" : "commit"} you reviewed.` };
      }
      // Fetched before the write queue, so waiting on GitHub holds up no Run or Task reading the library.
      const checked = await fetchAndCheck(origin);
      if (!checked.ok) return checked;
      const { review } = checked;
      const other = notReviewed(review.version, reviewed, uploaded, uploaded ? "Review it again." : "Review the Skill again.");
      if (other !== undefined) return other;
      const { skipped: _, ...kept } = review;
      const skill: LibrarySkill = {
        ...kept,
        ...(kept.source.kind === "github" && origin.kind === "github" && { source: { ...kept.source, link: origin.link.trim() } }),
        audience: { factory: [], assistant: false },
        enabled: false,
        changed: changed(uploaded ? "Uploaded" : "Added from GitHub"),
      };
      const files: BrainFile[] = checked.files
        .filter((file) => !isSkippedSkillPath(file.path))
        .map((file) => ({ path: `${skillFolder(skill.name)}/${file.path}`, bytes: file.bytes, ...(file.executable === true && { executable: true }) }));
      return serially(async () => {
        // Another Skill may have taken the name while this one was fetched.
        const taken = await nameTaken(skill.name);
        if (taken !== undefined) return { ok: false, error: taken };
        await brain.commit({ message: `Add Skill ${describe(skill)}, disabled and for nobody`, pages: [], files: [...files, manifestFile(skill)] });
        return { ok: true, skill };
      });
    },

    aim(name, raw) {
      return change(name, (skill) => {
        const parsed = parseAudience(raw);
        if (!parsed.ok) return parsed;
        if (parsed.audience.assistant && skill.runsCode) {
          return { ok: false, error: `${skill.name} has scripts, and the Assistant has no shell: it can't be on for the Assistant.` };
        }
        const next = { ...skill, audience: parsed.audience, changed: changed("Changed who it's for") };
        return { skill: next, message: `Skill ${describe(next)} is now for ${skillAudienceText(parsed.audience)}` };
      });
    },

    setEnabled(name, enabled) {
      const builtIn = BUILT_IN_SKILLS.find((skill) => skill.name === name);
      if (builtIn !== undefined) return switchBuiltIn(builtIn, enabled);
      return change(name, (skill) => {
        if (typeof enabled !== "boolean") return { ok: false, error: "Enabled must be true or false." };
        const next = { ...skill, enabled, changed: changed(enabled ? "Enabled" : "Disabled") };
        return { skill: next, message: `${enabled ? "Enable" : "Disable"} Skill ${describe(next)}` };
      });
    },

    remove(name) {
      return serially(async () => {
        const skill = typeof name === "string" ? await manifest(name) : undefined;
        if (skill === undefined) return missing(name);
        const files = await brain.listFiles(skillFolder(skill.name));
        await brain.commit({ message: `Remove Skill ${describe(skill)}`, pages: [], remove: [manifestPath(skill.name), ...files] });
        return { ok: true, skill };
      });
    },

    async checkUpdate(name, origin) {
      const skill = typeof name === "string" ? await manifest(name) : undefined;
      if (skill === undefined) return missing(name);
      const fetched = await fetchUpdate(skill, origin);
      if (!fetched.ok) return fetched;
      const saved = await savedFiles(skill.name);
      const after = new Map(fetched.files.filter((file) => !isSkippedSkillPath(file.path)).map((file) => [file.path, file]));
      const changes: SkillFileChange[] = [];
      let unchanged = 0;
      for (const path of [...new Set([...saved.keys(), ...after.keys()])].sort()) {
        const before = saved.get(path);
        const now = after.get(path);
        if (before !== undefined && now !== undefined && sameBytes(before.bytes, now.bytes) && (before.executable === true) === (now.executable === true)) {
          unchanged++;
          continue;
        }
        const lines = textDiff(before?.bytes, now?.bytes);
        changes.push({
          path,
          change: before === undefined ? "added" : now === undefined ? "removed" : "changed",
          runsCode: runsCode(now ?? before!),
          ...(lines !== undefined && { lines }),
        });
      }
      changes.sort((a, b) => Number(b.path === SKILL_ENTRY) - Number(a.path === SKILL_ENTRY) || a.path.localeCompare(b.path));
      const { review } = fetched;
      return {
        ok: true,
        update: {
          name: skill.name,
          from: skill.version,
          review,
          changes,
          unchanged,
          upToDate: review.version === skill.version && changes.length === 0,
          ...(skill.audience.assistant && review.runsCode && { assistantOff: assistantOffNote(skill.name) }),
        },
      };
    },

    async approveUpdate(name, origin): Promise<SkillUpdateResult> {
      const skill = typeof name === "string" ? await manifest(name) : undefined;
      if (skill === undefined) return missing(name);
      const uploaded = skill.source.kind === "upload";
      const reviewed = reviewedVersion(origin);
      if (reviewed === undefined) {
        return {
          ok: false,
          error: `${uploaded ? "Upload the new version" : "Check for update"} first: approving needs the ${uploaded ? "content hash" : "commit"} you reviewed.`,
        };
      }
      if (reviewed === skill.version) return { ok: false, error: `${skill.name} is already at version ${shortSkillVersion(skill.version)}.` };
      // Fetched before the write queue, so waiting on GitHub holds up no Run or Task reading the library.
      const fetched = await fetchUpdate(skill, origin);
      if (!fetched.ok) return fetched;
      const { review } = fetched;
      const other = notReviewed(review.version, reviewed, uploaded, uploaded ? "Upload it again." : "Check for update again.");
      if (other !== undefined) return other;
      const files: BrainFile[] = fetched.files
        .filter((file) => !isSkippedSkillPath(file.path))
        .map((file) => ({ path: `${skillFolder(skill.name)}/${file.path}`, bytes: file.bytes, ...(file.executable === true && { executable: true }) }));
      return serially(async (): Promise<SkillUpdateResult> => {
        // The Skill as it is now: it may have been aimed, switched, updated or removed while the new version was fetched.
        const current = await manifest(skill.name);
        if (current === undefined) return missing(name);
        if (current.version !== skill.version) {
          return { ok: false, error: `${skill.name} changed to version ${shortSkillVersion(current.version)} meanwhile. Check for update again.` };
        }
        const takenOff = current.audience.assistant && review.runsCode;
        const { skipped: _, ...kept } = review;
        const next: LibrarySkill = {
          ...kept,
          audience: takenOff ? { ...current.audience, assistant: false } : current.audience,
          enabled: current.enabled,
          changed: changed(`Updated from version ${shortSkillVersion(current.version)}${takenOff ? ", and taken off for the Assistant: it has scripts now" : ""}`),
        };
        const keep = new Set(files.map((file) => file.path));
        const stale = (await brain.listFiles(skillFolder(current.name))).filter((path) => !keep.has(path));
        await brain.commit({
          message: `Update Skill ${describe(next)} from version ${shortSkillVersion(current.version)}${takenOff ? ", and take it off for the Assistant: it has scripts now" : ""}`,
          pages: [],
          files: [...files, manifestFile(next)],
          remove: stale,
        });
        return { ok: true, skill: next, ...(takenOff && { note: assistantOffNote(current.name) }) };
      });
    },

    enabledFor,

    async disabledBuiltIns() {
      return new Set((await builtIns()).filter((skill) => !skill.enabled).map((skill) => skill.name));
    },

    deliver(reader) {
      // In the write queue, so no add, update or removal lands between reading a manifest and its files.
      return serially(async () => {
        const delivered: DeliveredSkill[] = [];
        // Each Skill's files are read once, and checked here for the Assistant, as `enabledFor` would.
        for (const skill of await aimedAt(reader)) {
          const files: SkillFile[] = [...(await savedFiles(skill.name)).values()];
          // The Assistant has no shell: whatever its manifest says, a Skill with a file that would run code never reaches it.
          if (reader === "assistant" && files.some((file) => runsCode(file))) continue;
          delivered.push({ name: skill.name, version: skill.version, files: files.sort(skillFileOrder) });
        }
        return delivered;
      });
    },
  };

  /**
   * A new version of a Skill, fetched and checked: a GitHub Skill's from the
   * link it was added from (at `origin.commit` when approving), an uploaded
   * Skill's from the upload. Each kind updates only from its own source.
   */
  async function fetchUpdate(skill: LibrarySkill, origin: SkillOrigin | undefined): Promise<{ ok: true; files: readonly SkillFile[]; review: SkillReview } | SkillRefusal> {
    if (skill.source.kind === "upload") {
      if (origin?.kind !== "upload") return { ok: false, error: `${skill.name} was uploaded: upload its new version as a folder or a zip.` };
      return fetchAndCheck(origin, skill.name);
    }
    if (origin?.kind === "upload") return { ok: false, error: `${skill.name} came from GitHub: use Check for update to get its new version.` };
    const fetched = await fetchAndCheck({ kind: "github", link: updateLink(skill.source), ...(origin?.commit !== undefined && { commit: origin.commit }) }, skill.name);
    if (!fetched.ok) return fetched;
    const source = fetched.review.source as GitHubSkillOrigin;
    return { ...fetched, review: { ...fetched.review, source: { ...source, ...(skill.source.link !== undefined && { link: skill.source.link }) } } };
  }

  /** The files the library has for a Skill, by their paths inside its folder, each with its executable bit as the Brain keeps it. */
  async function savedFiles(name: string): Promise<Map<string, SkillFile>> {
    const folder = skillFolder(name);
    const executable = new Set(await brain.executableFiles(folder));
    const files = new Map<string, SkillFile>();
    for (const path of await brain.listFiles(folder)) {
      const inSkill = path.slice(folder.length + 1);
      files.set(inSkill, { path: inSkill, bytes: (await brain.readFile(path)) ?? new Uint8Array(), ...(executable.has(path) && { executable: true }) });
    }
    return files;
  }

  /** Whether any file saved for the Skill would run code, from the files themselves (and the Brain's executable bits) rather than its manifest. */
  async function savedFilesRunCode(name: string): Promise<boolean> {
    return [...(await savedFiles(name)).values()].some((file) => runsCode(file));
  }
}

/** The version the owner reviewed, as `origin` carries it: an upload's content hash or a GitHub commit. Undefined if it carries none. */
function reviewedVersion(origin: SkillOrigin | undefined): string | undefined {
  const reviewed = origin?.kind === "upload" ? origin.hash : origin?.commit;
  return typeof reviewed === "string" && reviewed.trim() !== "" ? reviewed.trim() : undefined;
}

/** Refuses a version other than the one the owner reviewed, saying what came instead; `again` says what to do. */
function notReviewed(version: string, reviewed: string, uploaded: boolean, again: string): SkillRefusal | undefined {
  if (version === reviewed) return undefined;
  const came = uploaded ? `The upload's content hash is ${version}` : `GitHub gave commit ${version}`;
  return { ok: false, error: `${came}, not the ${reviewed} you reviewed. ${again}` };
}

function missing(name: unknown): SkillRefusal {
  return { ok: false, error: `The library has no Skill called ${JSON.stringify(name)}.`, missing: true };
}

function assistantOffNote(name: string): string {
  return `The new version of ${name} has scripts, and the Assistant has no shell: approving it takes ${name} off for the Assistant.`;
}

/**
 * Where Check for update looks: the link the Skill was added from, or, for a
 * link pinned to a commit (or none recorded), the folder on the repo's
 * default branch.
 */
function updateLink(source: LibraryGitHubSource): string {
  if (source.link !== undefined && !/\/(?:tree|blob)\/[0-9a-f]{40}(?:\/|$)/.test(source.link)) return source.link;
  return `https://github.com/${source.repo}${source.path === "" ? "" : `/tree/HEAD/${source.path}`}`;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** Lines compared at most, before and after multiplied, so a long file can't make the comparison slow. */
const MAX_DIFF_CELLS = 4_000_000;

/** A file's change line by line, or undefined for a binary file or one too long to compare. */
function textDiff(before: Uint8Array | undefined, after: Uint8Array | undefined): DiffLine[] | undefined {
  const from = before === undefined ? undefined : text(before);
  const to = after === undefined ? undefined : text(after);
  if ((before !== undefined && from === undefined) || (after !== undefined && to === undefined)) return undefined;
  const count = (value: string | undefined) => (value === undefined ? 0 : value.split("\n").length);
  if (count(from) * count(to) > MAX_DIFF_CELLS) return undefined;
  return lineDiff(from, to ?? "");
}

/** Bytes as text, or undefined if they aren't UTF-8 text. */
function text(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** SKILL.md first, then the rest by path. */
function skillFileOrder(a: SkillFile, b: SkillFile): number {
  return Number(b.path === SKILL_ENTRY) - Number(a.path === SKILL_ENTRY) || a.path.localeCompare(b.path);
}

function skillFolder(name: string): string {
  return `${BRAIN_PATHS.skills}/${name}`;
}

function manifestPath(name: string): string {
  return `${BRAIN_PATHS.skills}/${name}.json`;
}

function manifestFile(skill: LibrarySkill): BrainFile {
  return { path: manifestPath(skill.name), bytes: new TextEncoder().encode(`${JSON.stringify(skill, null, 2)}\n`) };
}

/**
 * A Skill as a commit message names it: "trip-planner (version 1a2b3c4, from
 * github.com/…)", or for an upload "trip-planner (version 1a2b3c4, uploaded,
 * content hash sha256:…)".
 */
function describe(skill: LibrarySkill): string {
  const from = skill.source.kind === "upload" ? `uploaded, content hash sha256:${skill.source.hash}` : `from ${skill.source.url.replace(/^https?:\/\//, "")}`;
  return `${skill.name} (version ${shortSkillVersion(skill.version)}, ${from})`;
}

/** Who a Skill is for, from untrusted values: known audiences in canonical order, `everyone` alone if named. */
function parseAudience(raw: unknown): { ok: true; audience: SkillAudience } | SkillRefusal {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as { factory?: unknown; assistant?: unknown };
  if (!Array.isArray(value.factory) || value.factory.some((item) => typeof item !== "string")) {
    return { ok: false, error: "Say which factory audiences the Skill is for, as a list (empty for none)." };
  }
  if (typeof value.assistant !== "boolean") return { ok: false, error: "Say whether the Skill is for the Assistant, true or false." };
  const named = new Set((value.factory as string[]).map((item) => item.trim().toLowerCase()));
  const unknown = [...named].filter((item) => !(LESSON_AUDIENCES as readonly string[]).includes(item));
  if (unknown.length > 0) {
    return { ok: false, error: `A Skill can't be for ${JSON.stringify(unknown[0])}; it can be for any of ${LESSON_AUDIENCES.join(", ")}.` };
  }
  const factory: readonly LessonAudience[] = named.has(EVERYONE) ? [EVERYONE] : LESSON_AUDIENCES.filter((audience) => named.has(audience));
  return { ok: true, audience: { factory, assistant: value.assistant } };
}

/** A manifest from the Brain, checked field by field, so a hand edit can't widen who a Skill reaches. */
function readManifest(name: string, raw: unknown): LibrarySkill {
  const value = raw as Partial<LibrarySkill> & Record<string, unknown>;
  if (value.name !== name) throw new Error(`its name is ${JSON.stringify(value.name)}`);
  if (typeof value.version !== "string") throw new Error("it has no version");
  const source = manifestSource(value.source, value.version);
  const audience = parseAudience(value.audience);
  const files = Array.isArray(value.files) ? value.files : [];
  const infos = files.map((file) => ({ path: String(file.path), size: Number(file.size) || 0, runsCode: file.runsCode === true }));
  return {
    name,
    description: typeof value.description === "string" ? value.description : "",
    version: value.version,
    source,
    files: infos,
    runsCode: value.runsCode === true || infos.some((file) => file.runsCode),
    audience: audience.ok ? audience.audience : { factory: [], assistant: false },
    enabled: value.enabled === true,
    changed: {
      at: typeof value.changed?.at === "string" ? value.changed.at : "",
      why: typeof value.changed?.why === "string" ? value.changed.why : "",
    },
  };
}

function manifestSource(raw: unknown, version: string): LibrarySkillSource {
  const source = (typeof raw === "object" && raw !== null ? raw : {}) as Record<keyof LibraryGitHubSource | "hash", unknown>;
  if (source.kind === "upload" && typeof source.hash === "string") return { kind: "upload", hash: source.hash };
  if (source.kind !== "github" || typeof source.url !== "string") throw new Error("it has no source");
  return {
    kind: "github",
    repo: String(source.repo ?? ""),
    path: String(source.path ?? ""),
    commit: String(source.commit ?? version),
    url: source.url,
    ...(typeof source.link === "string" && { link: source.link }),
  };
}

/**
 * An upload's files as the Skill's folder holds them: unpacked if a zip, with
 * paths refused if they are absolute or have `..`, and cut down to the folder
 * of its one `SKILL.md`. What lies outside that folder is listed, not kept.
 */
function unpackUpload(origin: UploadOrigin): { ok: true; files: SkillFile[]; outside: string[] } | SkillRefusal {
  let files: readonly SkillFile[];
  if (origin.zip instanceof Uint8Array) {
    const unpacked = unpackZip(origin.zip);
    if (!unpacked.ok) return unpacked;
    files = unpacked.files;
  } else if (Array.isArray(origin.files) && origin.files.every((file) => typeof file?.path === "string" && file.bytes instanceof Uint8Array)) {
    const seen = new Set<string>();
    const tidied: SkillFile[] = [];
    for (const file of origin.files) {
      const problem = uploadPathProblem(file.path);
      if (problem !== undefined) return { ok: false, error: problem };
      const path = uploadPath(file.path);
      if (seen.has(path)) return { ok: false, error: `The upload has ${JSON.stringify(path)} twice.` };
      seen.add(path);
      tidied.push({ path, bytes: file.bytes, ...(file.executable === true && { executable: true }) });
    }
    files = tidied;
  } else {
    return { ok: false, error: "Upload a folder or a zip with a SKILL.md." };
  }
  const found = findSkillFolder(
    files.map((file) => file.path),
    "the upload",
  );
  if (!found.ok) return found;
  const { inside, outside } = splitAtFolder(files, found.folder);
  return { ok: true, files: inside, outside: outside.map((file) => file.path) };
}

/**
 * The content hash an uploaded Skill is known by: SHA-256 over each kept file's
 * path, size and bytes, in path order, so the same files give the same hash
 * however they were zipped. Dot-files, which the library doesn't keep, don't count.
 */
export function skillContentHash(files: readonly SkillFile[]): string {
  const hash = createHash("sha256");
  const kept = files.filter((file) => !isSkippedSkillPath(file.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const file of kept) {
    hash.update(`${file.path}\0${file.bytes.length}\0`);
    hash.update(file.bytes);
  }
  return hash.digest("hex");
}

/**
 * The `name` and `description` in a SKILL.md's YAML front matter: plain,
 * quoted, or a folded (`>`) or literal (`|`) block.
 */
export function skillFrontMatter(skill: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(skill.replace(/^﻿/, ""));
  if (!match) return {};
  const lines = match[1]!.split(/\r?\n/);
  const fields: Record<string, string> = {};
  for (let index = 0; index < lines.length; index++) {
    const field = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[index]!);
    if (!field) continue;
    const [, key, rest] = field as unknown as [string, string, string];
    if (/^[>|][-+]?\s*$/.test(rest)) {
      const block: string[] = [];
      while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]!) || lines[index + 1]!.trim() === "")) block.push(lines[++index]!.trim());
      fields[key] = rest.startsWith(">") ? block.filter(Boolean).join(" ") : block.join("\n").trim();
    } else {
      fields[key] = unquote(rest.trim());
    }
  }
  return {
    ...(fields.name ? { name: fields.name } : {}),
    ...(fields.description ? { description: fields.description } : {}),
  };
}

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.startsWith('"') ? value.slice(1, -1).replace(/\\"/g, '"') : value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function kilobytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

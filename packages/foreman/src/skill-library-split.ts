import { BRAIN_PATHS } from "./brain.ts";
import { isBuiltInSkill } from "./built-in-skills.ts";
import { EVERYONE, LESSON_AUDIENCES, type LessonAudience } from "./lesson-tags.ts";
import type { BrainFile, BrainStore } from "./ports/index.ts";
import { describeSkill, isSkillName, libraryFolder, manifestSource, runsCode } from "./skill-library.ts";
import { skillAudienceText, SKILL_LIBRARY_LABELS, type SkillLibraryName } from "./skill-words.ts";

/** The first line of the commit that splits the library. */
export const SKILL_LIBRARY_SPLIT = "Split the Skill Library into Factory skills and Assistant skills";

/** A Skill, or a Built-in skill's switch, as it moves. */
interface Move {
  readonly name: string;
  /** What it leaves: its manifest and files where spec #128 kept them. */
  readonly from: readonly string[];
  /** What it becomes. */
  readonly to: readonly BrainFile[];
  /** How the commit message tells it. */
  readonly line: string;
}

/**
 * Splits a Skill Library saved before it had two libraries (spec #128:
 * `skills/<name>/` and `skills/<name>.json`, each Skill for factory agents by
 * audience, the Assistant, or both) into Factory skills and Assistant skills,
 * in one Brain commit that says where each Skill went:
 *
 * - for factory agents only: Factory skills, as it was;
 * - for the Assistant only: Assistant skills, as it was;
 * - for nobody: Factory skills, disabled;
 * - for both: a copy in each, each keeping the version and the enabled state,
 *   the Factory copy its audiences;
 * - a Skill that runs code never becomes an Assistant skill: its Assistant
 *   copy is dropped (one that was only for the Assistant stays in Factory
 *   skills, disabled and for nobody), and the commit says so;
 * - a Role-pack Built-in skill's switch moves to Factory skills as it was.
 *
 * Every file moves with its bytes and executable bit, and git keeps the old
 * paths' history. Nothing is lost: a manifest it can't read, or a Skill whose
 * place is already taken, stays where it is, and is logged. Run again, it
 * finds nothing left to move and commits nothing.
 */
export async function splitSkillLibrary(brain: BrainStore, now: Date): Promise<void> {
  const all = await brain.listFiles(BRAIN_PATHS.skills);
  const unsplit = all.flatMap((path) => /^skills\/([^/]+)\.json$/.exec(path)?.[1] ?? []);
  if (unsplit.length === 0) return;
  const left: string[] = [];
  let moves: Move[] = [];
  for (const name of unsplit) {
    const move = await planMove(brain, name, now.toISOString());
    if (typeof move === "string") left.push(move);
    else moves.push(move);
  }
  // A move may not write over anything this split doesn't move away (a Skill left in place, or one already split).
  const existing = new Set(all);
  for (;;) {
    const freed = new Set(moves.flatMap((move) => move.from));
    const blocked = moves.filter((move) => move.to.some((file) => existing.has(file.path) && !freed.has(file.path)));
    if (blocked.length === 0) break;
    moves = moves.filter((move) => !blocked.includes(move));
    left.push(...blocked.map((move) => `${move.name}: its place in the new libraries is already taken`));
  }
  if (left.length > 0) console.error(`The Skill Library's split left these where they are, unchanged:\n${left.map((line) => `- ${line}`).join("\n")}`);
  if (moves.length === 0) return;
  const files = moves.flatMap((move) => move.to);
  const written = new Set(files.map((file) => file.path));
  await brain.commit({
    message: [
      SKILL_LIBRARY_SPLIT,
      "",
      ...moves.map((move) => `- ${move.line}`),
      ...(left.length > 0 ? ["", "Left where they were, unchanged:", ...left.map((line) => `- ${line}`)] : []),
    ].join("\n"),
    pages: [],
    files,
    remove: moves.flatMap((move) => move.from).filter((path) => !written.has(path)),
  });
}

/** Where one old manifest's Skill goes, or why it stays where it is. */
async function planMove(brain: BrainStore, name: string, at: string): Promise<Move | string> {
  const oldManifest = `${BRAIN_PATHS.skills}/${name}.json`;
  const bytes = await brain.readFile(oldManifest);
  if (bytes === undefined) return `${name}: its manifest is gone`;
  if (isBuiltInSkill(name)) {
    return {
      name,
      from: [oldManifest],
      to: [{ path: `${libraryFolder("factory")}/${name}.json`, bytes }],
      line: `Built-in skill ${name}: its Enable switch moves to Factory skills as it was`,
    };
  }
  if (!isSkillName(name)) return `${name}: not a name a Skill may have`;
  let raw: Record<string, unknown>;
  let described: string;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (typeof raw !== "object" || raw === null || raw.name !== name || typeof raw.version !== "string") throw new Error("not a manifest");
    described = describeSkill({ name, version: raw.version, source: manifestSource(raw.source, raw.version) });
  } catch {
    return `${name}: its manifest can't be read`;
  }

  const folder = `${BRAIN_PATHS.skills}/${name}`;
  const paths = await brain.listFiles(folder);
  const executable = new Set(await brain.executableFiles(folder));
  const saved: { path: string; bytes: Uint8Array; executable?: true }[] = [];
  for (const path of paths) {
    const content = await brain.readFile(path);
    if (content === undefined) return `${name}: its file ${path} can't be read`;
    saved.push({ path: path.slice(folder.length + 1), bytes: content, ...(executable.has(path) && { executable: true }) });
  }

  const { factory, assistant: forAssistant } = oldAudience(raw.audience);
  const enabled = raw.enabled === true;
  const manifestRunsCode = raw.runsCode === true || (Array.isArray(raw.files) && raw.files.some((file) => (file as { runsCode?: unknown })?.runsCode === true));
  const codeRuns = manifestRunsCode || saved.some((file) => runsCode(file));

  const copies: { library: SkillLibraryName; audience?: readonly LessonAudience[]; enabled: boolean }[] = [];
  const said: string[] = [];
  if (factory.length > 0) {
    copies.push({ library: "factory", audience: factory, enabled });
    said.push(`Factory skills, for ${skillAudienceText(factory)}, ${enabled ? "enabled" : "disabled"}`);
  }
  if (forAssistant && !codeRuns) {
    copies.push({ library: "assistant", enabled });
    said.push(`Assistant skills, ${enabled ? "enabled" : "disabled"}`);
  }
  if (copies.length === 0) {
    copies.push({ library: "factory", audience: [], enabled: false });
    said.push(forAssistant ? "Factory skills, disabled and for nobody: it was only for the Assistant" : "Factory skills, disabled: it was for nobody");
  }
  const dropped = forAssistant && codeRuns ? "; its Assistant copy is dropped: it runs code, and the Assistant has no shell" : "";

  const { audience: _, library: __, ...kept } = raw;
  const to: BrainFile[] = copies.flatMap((copy) => {
    const manifest = {
      ...kept,
      library: copy.library,
      ...(copy.audience !== undefined && { audience: copy.audience }),
      enabled: copy.enabled,
      changed: { at, why: `Moved into ${SKILL_LIBRARY_LABELS[copy.library]} when the Skill Library split in two` },
    };
    const into = `${libraryFolder(copy.library)}/${name}`;
    return [
      ...saved.map((file) => ({ path: `${into}/${file.path}`, bytes: file.bytes, ...(file.executable === true && { executable: true }) })),
      { path: `${into}.json`, bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) },
    ];
  });
  return { name, from: [oldManifest, ...paths], to, line: `${described}: ${said.join(", and ")}${dropped}` };
}

/**
 * Who an old manifest's Skill was for, read as the library read it then:
 * known factory audiences in canonical order (`everyone` alone if named), and
 * the Assistant; anything it couldn't read made the Skill for nobody.
 */
function oldAudience(raw: unknown): { factory: readonly LessonAudience[]; assistant: boolean } {
  const nobody = { factory: [], assistant: false };
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as { factory?: unknown; assistant?: unknown };
  if (!Array.isArray(value.factory) || value.factory.some((item) => typeof item !== "string") || typeof value.assistant !== "boolean") return nobody;
  const named = new Set((value.factory as string[]).map((item) => item.trim().toLowerCase()));
  if ([...named].some((item) => !(LESSON_AUDIENCES as readonly string[]).includes(item))) return nobody;
  return { factory: named.has(EVERYONE) ? [EVERYONE] : LESSON_AUDIENCES.filter((audience) => named.has(audience)), assistant: value.assistant };
}

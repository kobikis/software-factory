import { runsCode, type AssistantTaskSkill } from "@software-factory/foreman";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SKILLS_PLUGIN_NAME, type TaskSkills } from "../protocol.ts";

/**
 * A Task's Skills on disk, for the Assistant (ADR-0004, Skill Library
 * amendment): the factory writes them as a local plugin named `library`
 * (`.claude-plugin/plugin.json` and `skills/<name>/…`), every file read-only
 * and no exec bit, under the Assistant's Skills folder, which its container
 * mounts read-only. Each set of Skills gets a folder named by a hash of what
 * it holds, never changed once written, so a Task keeps the versions it
 * started with while later Tasks get newer ones.
 */

/** Where the Assistant's Skills are written by default: beside its data folder, never inside it. */
export function defaultSkillsDir(dataDir: string): string {
  return `${dataDir}-skills`;
}

/** A Skill's name, as the library allows it. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A segment of a path inside a Skill, as the Brain keeps it: no dot-files, no `..`. */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Folders being written are named this way, so a half-written one is never taken for a set of Skills. */
const WRITING = ".writing-";

/**
 * The Skills the Assistant may be given: each with a sound name and paths,
 * a SKILL.md at its top, and no file that would run code. The Foreman checks
 * all this already; this is the last check before anything is written.
 */
export function deliverableSkills(skills: readonly AssistantTaskSkill[]): AssistantTaskSkill[] {
  const names = new Set<string>();
  return skills.filter((skill) => {
    if (!SKILL_NAME.test(skill.name) || names.has(skill.name) || typeof skill.version !== "string" || skill.version === "") return false;
    if (!skill.files.some((file) => file.path === "SKILL.md")) return false;
    if (skill.files.some((file) => !file.path.split("/").every((segment) => SEGMENT.test(segment)) || runsCode(file))) return false;
    names.add(skill.name);
    return true;
  });
}

/** The folder name for a set of Skills: a hash of every name, version, path and byte, so the same set reuses its folder. */
function snapshotName(skills: readonly AssistantTaskSkill[]): string {
  const hash = createHash("sha256");
  for (const skill of [...skills].sort((a, b) => a.name.localeCompare(b.name))) {
    hash.update(`skill\0${skill.name}\0${skill.version}\0`);
    for (const file of [...skill.files].sort((a, b) => a.path.localeCompare(b.path))) {
      hash.update(`file\0${file.path}\0${file.bytes.length}\0`);
      hash.update(file.bytes);
    }
  }
  return hash.digest("hex").slice(0, 32);
}

/**
 * Writes the Skills the Assistant may be given (`deliverableSkills`) under
 * `skillsDir` as a read-only plugin, or reuses the folder that already holds
 * exactly them. Returns what the Task is told, and the folder's name, or
 * undefined when none may be given.
 */
export async function writeSkillsPlugin(skillsDir: string, skills: readonly AssistantTaskSkill[]): Promise<{ readonly folder: string; readonly given: TaskSkills } | undefined> {
  const deliverable = deliverableSkills(skills);
  if (deliverable.length === 0) return undefined;
  const folder = snapshotName(deliverable);
  const plugin = join(skillsDir, folder);
  const given: TaskSkills = { plugin, skills: deliverable.map(({ name, version }) => ({ name, version })) };
  if (await exists(plugin)) return { folder, given };
  await mkdir(skillsDir, { recursive: true, mode: 0o700 });
  const writing = join(skillsDir, `${WRITING}${randomUUID()}`);
  try {
    const manifest = { name: SKILLS_PLUGIN_NAME, description: "The owner's Skill Library: Skills turned on for the Assistant." };
    await put(join(writing, ".claude-plugin", "plugin.json"), new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`));
    for (const skill of deliverable) {
      for (const file of skill.files) await put(join(writing, "skills", skill.name, ...file.path.split("/")), file.bytes);
    }
    await lockDown(writing);
    await rename(writing, plugin);
  } catch (error) {
    await remove(writing);
    // Another Task wrote the same Skills first: theirs is the same.
    if (await exists(join(plugin, ".claude-plugin", "plugin.json"))) return { folder, given };
    throw error;
  }
  return { folder, given };
}

/** Removes every set of Skills under `skillsDir` but those named in `keep`: the ones Tasks in flight were given. */
export async function pruneSkillsPlugins(skillsDir: string, keep: ReadonlySet<string>): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(skillsDir);
  } catch {
    return;
  }
  for (const entry of entries) if (!keep.has(entry)) await remove(join(skillsDir, entry));
}

async function put(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
}

/** Files readable only, folders readable and listable only: nothing in it can be changed or run. */
async function lockDown(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await lockDown(path);
    else await chmod(path, 0o444);
  }
  await chmod(dir, 0o555);
}

/** Removes a folder written read-only: its folders are made writable again first. */
async function remove(path: string): Promise<void> {
  const unlock = async (dir: string): Promise<void> => {
    const stat = await lstat(dir).catch(() => undefined);
    if (stat === undefined || !stat.isDirectory()) return;
    await chmod(dir, 0o700);
    for (const entry of await readdir(dir, { withFileTypes: true })) if (entry.isDirectory()) await unlock(join(dir, entry.name));
  };
  await unlock(path);
  await rm(path, { recursive: true, force: true });
}

async function exists(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => undefined)) !== undefined;
}

import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LIBRARY_PLUGIN, type DeliveredSkill } from "@software-factory/foreman";

/** A Skill's name as the library allows it, and so as a folder name. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** One segment of a path inside a Skill: no dot-files, no `..`, nothing absolute. */
const PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Writes a Run's Skills from the Skill Library into `folder` as the local
 * Claude Code plugin `library` (`--plugin-dir` takes it): its manifest at
 * `.claude-plugin/plugin.json` and each Skill at `skills/<name>/`. Every file
 * is read-only; one starting with a shebang may also be run, as the Skill
 * expects. A name or path the library would never have saved is refused, so
 * nothing is written outside `folder`.
 */
export async function writeLibraryPlugin(folder: string, skills: readonly DeliveredSkill[]): Promise<void> {
  for (const skill of skills) {
    if (!SKILL_NAME.test(skill.name)) throw new Error(`The Skill name ${JSON.stringify(skill.name)} can't be a folder of the library plugin.`);
    const bad = skill.files.find((file) => !file.path.split("/").every((segment) => PATH_SEGMENT.test(segment)));
    if (bad !== undefined) throw new Error(`The file ${JSON.stringify(bad.path)} of the Skill ${skill.name} can't be copied into a sandbox.`);
  }
  await mkdir(join(folder, ".claude-plugin"), { recursive: true });
  const manifest = {
    name: LIBRARY_PLUGIN,
    description: "The Skills from the factory's Skill Library aimed at this Run, at the versions it started with.",
  };
  await writeReadOnly(join(folder, ".claude-plugin", "plugin.json"), new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`));
  for (const skill of skills) {
    for (const file of skill.files) await writeReadOnly(join(folder, "skills", skill.name, ...file.path.split("/")), file.bytes);
  }
}

/** Removes a Run's library plugin folder; one already gone is fine. */
export async function removeLibraryPlugin(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true });
}

async function writeReadOnly(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: "wx" });
  await chmod(path, bytes[0] === 0x23 && bytes[1] === 0x21 ? 0o555 : 0o444);
}

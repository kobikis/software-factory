import { LESSON_AUDIENCE_LABELS, type LessonAudience } from "./lesson-tags.ts";
import { listed } from "./text.ts";
import type { BuiltInSkillView, SkillLibraryView, SkillVersion } from "./skill-library.ts";

// How the Skill Library and a Run's Skills used read to the owner,
// the same on every Surface: plain words, which each Surface formats.

/** A Skill's version as the owner reads it: a commit or a content hash, cut to 7 characters. */
export function shortSkillVersion(version: string): string {
  return version.slice(0, 7);
}

/** "trip-planner (version 1a2b3c4), packing-list (version 5d6e7f8)": the Skills a Run used. */
export function skillsUsedText(skills: readonly SkillVersion[]): string {
  return skills.map((skill) => `${skill.name} (version ${shortSkillVersion(skill.version)})`).join(", ");
}

/** Which factory agents a Factory skill is for, e.g. "Implementers and Reviewers", or "nobody". */
export function skillAudienceText(audience: readonly LessonAudience[]): string {
  return audience.length === 0 ? "nobody" : listed(audience.map((value) => LESSON_AUDIENCE_LABELS[value]));
}

/** One Skill of the library as a chat Surface lists it. */
export interface SkillListing {
  readonly name: string;
  /** "for Implementers and Reviewers". */
  readonly who: string;
  /** "enabled", "disabled" or "always on". */
  readonly state: string;
  /** "version 1a2b3c4", or for a Built-in skill "comes with the sandbox image". */
  readonly version: string;
}

/** The library as `skills` lists it in Slack: Factory skills, then the Built-in skills. */
export function skillListings(view: SkillLibraryView): {
  readonly factory: readonly SkillListing[];
  readonly builtIns: readonly SkillListing[];
} {
  const state = (skill: { readonly enabled: boolean }) => (skill.enabled ? "enabled" : "disabled");
  return {
    factory: view.factory.map((skill) => ({
      name: skill.name,
      who: `for ${skillAudienceText(skill.audience)}`,
      state: state(skill),
      version: `version ${shortSkillVersion(skill.version)}`,
    })),
    builtIns: view.builtIns.map((skill) => ({
      name: skill.name,
      who: builtInWho(skill),
      state: skill.kind === "process" ? "always on" : state(skill),
      version: "comes with the sandbox image",
    })),
  };
}

function builtInWho(skill: BuiltInSkillView): string {
  if (skill.kind === "process") return "for every Order: the Foreman starts Runs with it";
  return `for ${listed(skill.roles)} Implementers`;
}

/**
 * The words that ask a chat Surface to change the library (`skills disable
 * trip-planner` and the like), as a regex alternation: each Surface refuses
 * them, saying where the library changes.
 */
export const SKILL_CHANGE_VERBS = "add|install|upload|update|upgrade|enable|disable|turn|aim|change|set|remove|delete|uninstall";

/** What a chat Surface says when asked to change the library: it can't. */
export const SKILL_LIBRARY_READ_ONLY =
  "The Skill Library changes only on Factory settings in the factory UI, where you can review a Skill's files first.";

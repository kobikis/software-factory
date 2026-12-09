import { EVERYONE, LESSON_AUDIENCE_LABELS, LESSON_AUDIENCES, type LessonAudience } from "./lesson-tags.ts";

/**
 * Past this many Skills on for one audience, Settings → Skills warns: each
 * enabled Skill's description is in every prompt for its audience, which
 * costs tokens.
 */
export const SKILLS_PER_AUDIENCE_WARNING = 20;

/** An audience with more Skills on than SKILLS_PER_AUDIENCE_WARNING, and how many. */
export interface CrowdedSkillAudience {
  readonly audience: LessonAudience | "assistant";
  readonly label: string;
  readonly count: number;
}

/** What of a library Skill decides whom it reaches. */
interface AimedSkill {
  readonly enabled: boolean;
  readonly runsCode: boolean;
  readonly audience: { readonly factory: readonly LessonAudience[]; readonly assistant: boolean };
}

/**
 * The audiences more than SKILLS_PER_AUDIENCE_WARNING enabled Skills reach.
 * A factory audience counts its own Skills and everyone's; when everyone's
 * alone are over the limit, everyone is named instead of every audience.
 * The Assistant counts the Skills it can get, none with scripts.
 */
export function crowdedSkillAudiences(skills: readonly AimedSkill[]): CrowdedSkillAudience[] {
  const enabled = skills.filter((skill) => skill.enabled);
  const crowded: CrowdedSkillAudience[] = [];
  const add = (audience: CrowdedSkillAudience["audience"], label: string, count: number) => {
    if (count > SKILLS_PER_AUDIENCE_WARNING) crowded.push({ audience, label, count });
  };
  const forEveryone = enabled.filter((skill) => skill.audience.factory.includes(EVERYONE)).length;
  if (forEveryone > SKILLS_PER_AUDIENCE_WARNING) {
    add(EVERYONE, LESSON_AUDIENCE_LABELS[EVERYONE], forEveryone);
  } else {
    for (const audience of LESSON_AUDIENCES) {
      if (audience === EVERYONE) continue;
      const count = enabled.filter((skill) => skill.audience.factory.some((aimed) => aimed === audience || aimed === EVERYONE)).length;
      add(audience, LESSON_AUDIENCE_LABELS[audience], count);
    }
  }
  add("assistant", "the Assistant", enabled.filter((skill) => skill.audience.assistant && !skill.runsCode).length);
  return crowded;
}

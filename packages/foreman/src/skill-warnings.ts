import { EVERYONE, LESSON_AUDIENCE_LABELS, LESSON_AUDIENCES, type LessonAudience } from "./lesson-tags.ts";

/**
 * Past this many Skills on for one audience, or for the Assistant, Settings →
 * Skills warns: each enabled Skill's description is in every prompt for its
 * audience, which costs tokens.
 */
export const SKILLS_PER_AUDIENCE_WARNING = 20;

/** A factory audience with more Factory skills on than SKILLS_PER_AUDIENCE_WARNING, and how many. */
export interface CrowdedSkillAudience {
  readonly audience: LessonAudience;
  readonly label: string;
  readonly count: number;
}

/** What of a Factory skill decides whom it reaches. */
interface AimedSkill {
  readonly enabled: boolean;
  readonly audience: readonly LessonAudience[];
}

/**
 * The factory audiences more than SKILLS_PER_AUDIENCE_WARNING enabled Factory
 * skills reach. An audience counts its own Skills and everyone's; when
 * everyone's alone are over the limit, everyone is named instead of every audience.
 */
export function crowdedSkillAudiences(skills: readonly AimedSkill[]): CrowdedSkillAudience[] {
  const enabled = skills.filter((skill) => skill.enabled);
  const crowded: CrowdedSkillAudience[] = [];
  const add = (audience: LessonAudience, count: number) => {
    if (count > SKILLS_PER_AUDIENCE_WARNING) crowded.push({ audience, label: LESSON_AUDIENCE_LABELS[audience], count });
  };
  const forEveryone = enabled.filter((skill) => skill.audience.includes(EVERYONE)).length;
  if (forEveryone > SKILLS_PER_AUDIENCE_WARNING) {
    add(EVERYONE, forEveryone);
  } else {
    for (const audience of LESSON_AUDIENCES) {
      if (audience === EVERYONE) continue;
      add(audience, enabled.filter((skill) => skill.audience.some((aimed) => aimed === audience || aimed === EVERYONE)).length);
    }
  }
  return crowded;
}

/** How many Assistant skills are enabled, when more than SKILLS_PER_AUDIENCE_WARNING are; otherwise undefined. */
export function crowdedAssistantSkills(skills: readonly { readonly enabled: boolean }[]): number | undefined {
  const count = skills.filter((skill) => skill.enabled).length;
  return count > SKILLS_PER_AUDIENCE_WARNING ? count : undefined;
}

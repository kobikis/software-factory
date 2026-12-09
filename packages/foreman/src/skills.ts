/** The Claude Code plugin that ships Matt Pocock's skills (ADR-0001). */
export const SKILLS_PLUGIN = "mattpocock-skills";

/**
 * The local Claude Code plugin a Run's Skills from the Skill Library reach its
 * sandbox as, so the agent calls one `/library:<name>`. Never in a prompt:
 * the agent sees each Skill by its description and loads it when it fits.
 */
export const LIBRARY_PLUGIN = "library";

/**
 * The prompt that starts a Run on one of Matt Pocock's skills. Several of them
 * (to-spec, to-tickets, retro, …) are user-invocable only, so the Foreman
 * sends the plugin-qualified slash command as the Run's prompt rather than
 * leaving the model to choose the skill. Claude Code expands it in `-p` mode.
 */
export function skillPrompt(skill: string, args = ""): string {
  const trimmed = args.trim();
  return `/${SKILLS_PLUGIN}:${skill}${trimmed ? ` ${trimmed}` : ""}`;
}

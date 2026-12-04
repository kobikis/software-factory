/** The Claude Code plugin that ships Matt Pocock's skills (ADR-0001). */
export const SKILLS_PLUGIN = "mattpocock-skills";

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

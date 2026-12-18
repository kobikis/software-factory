import type { AssistantTaskView } from "./assistant-tasks.ts";

/**
 * Factory lines: short lines the factory itself writes under an Assistant
 * Task's answer, such as "Stopped looking after 40 lookups.". They are the
 * factory's own words, never the model's, and every Surface shows them the
 * same way, as text: muted lines on the web, italic lines in Slack, plain lines
 * on Telegram. A button the owner presses is never one: that is a proposal.
 */
export function withFactoryLine<T extends AssistantTaskView>(task: T, line: string): T {
  const lines = task.factoryLines ?? [];
  if (lines.includes(line)) return task;
  return { ...task, factoryLines: [...lines, line] };
}

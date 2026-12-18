import type { AssistantTaskView } from "./assistant-tasks.ts";
import { mcpSkippedText } from "./mcp-connection-words.ts";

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

/**
 * Every line the factory shows under a Task's answer, in order: first one for
 * each MCP connection it skipped after a private read (#257, `mcpSkippedText`),
 * then its factory lines. Slack and Telegram render these, then the Cost and
 * Skills used; the web shows the skipped connections as their own list, then
 * the factory lines. All built from the Task, never from the answer's text.
 */
export function assistantTaskFactoryLines(task: AssistantTaskView): readonly string[] {
  return [...(task.skippedConnections ?? []).map(mcpSkippedText), ...(task.factoryLines ?? [])];
}

import type { TaskCost } from "../protocol.ts";

/**
 * The model behind the Assistant. It does read-only research: it may look
 * things up, but has no shell, no files and nothing that sends, creates or
 * changes anything (ADR-0004).
 */
export interface AssistantRuntime {
  /**
   * Researches the owner's request and returns the answer for the owner.
   * Reports the Task's Cost so far, in total, as it learns it. Throws with a
   * reason the owner can read when the Task can't be done. Calls
   * `readExternal` when it reads untrusted content (the owner's mail,
   * calendar or Drive, or the web), so what it remembers of the Task is
   * marked as coming from external content.
   */
  research(text: string, reportCost: (cost: TaskCost) => void, readExternal?: () => void): Promise<string>;
}

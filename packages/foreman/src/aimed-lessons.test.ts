import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const TARGET_REPO = "kobikis/example-app";

function ticketsMessage(tickets: unknown): string {
  return ["Here is the breakdown.", "", "```json", JSON.stringify(tickets), "```"].join("\n");
}

/** A lesson page as the Brain keeps it; `tags` is its front matter, none for a lesson from before tags. */
function lessonPage(title: string, text: string, tags?: { audience: string; areas: string; recurrences?: number }) {
  const front = tags ? `---\naudience: ${tags.audience}\nareas: ${tags.areas}\nrecurrences: ${tags.recurrences ?? 0}\n---\n` : "";
  return `${front}# ${title}\n\n- Learned: 2026-11-20T10:00:00.000Z via Slack\n\n${text}\n`;
}

const LESSONS = {
  "lessons/2026-11-20-backend.md": lessonPage("Validate at the boundary", "BACKEND-LESSON", { audience: "backend", areas: "all" }),
  "lessons/2026-11-20-reviewers.md": lessonPage("Read the tests first", "REVIEWER-LESSON", { audience: "reviewer, frontend", areas: "all" }),
  "lessons/2026-11-20-pm.md": lessonPage("Ask about feature flags", "PM-LESSON", { audience: "pm", areas: "all" }),
  "lessons/2026-11-20-verifier.md": lessonPage("Boot from a clean clone", "VERIFIER-LESSON", { audience: "verifier", areas: "all" }),
  "lessons/2026-11-20-old.md": lessonPage("Keep commits small", "UNTAGGED-LESSON"),
};

/** An Order on a repo whose Brain already holds LESSONS: its PM Runs, then a backend Ticket's Implementer at work. */
async function building() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  await ports.brainStore.commit({ message: "Earlier lessons", pages: Object.entries(LESSONS).map(([path, content]) => ({ path, content })) });
  const foreman = createForeman(ports);
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });
  if (!started.ok) throw new Error(started.error);
  await ports.agentRunner.finish("run-1");
  await ports.agentRunner.finish("run-2", "# Dark mode\n\nA toggle.");
  await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
  await ports.agentRunner.finish("run-3", ticketsMessage([{ key: "T1", title: "Persist the choice", body: "Remember it.", roles: ["backend"], blockedBy: [] }]));
  const prompt = (runId: string) => ports.agentRunner.runs.find((run) => run.runId === runId)!.request.prompt;
  return { foreman, ports, prompt };
}

describe("aimed lessons: each Run's prompt carries only the Brain lessons for it", () => {
  it("a backend Implementer's prompt carries the backend lesson and not a frontend Reviewer's", async () => {
    const { prompt } = await building();

    const implementer = prompt("run-4");
    expect(implementer).toContain("## Lessons from the Brain");
    expect(implementer).toContain("### Validate at the boundary");
    expect(implementer).toContain("BACKEND-LESSON");
    expect(implementer).toContain("UNTAGGED-LESSON");
    expect(implementer).not.toContain("REVIEWER-LESSON");
    expect(implementer).not.toContain("PM-LESSON");
    expect(implementer).not.toContain("VERIFIER-LESSON");
  });

  it("the Ticket's Reviewer reads the Reviewers' lessons and its Role's", async () => {
    const { ports, prompt } = await building();
    await ports.agentRunner.finish("run-4", "Done.");

    const reviewer = ports.agentRunner.runs.find((run) => run.request.readOnly === true)!;
    expect(reviewer.request.role).toBe("backend");
    expect(prompt(reviewer.runId)).toContain("REVIEWER-LESSON");
    expect(prompt(reviewer.runId)).toContain("BACKEND-LESSON");
    expect(prompt(reviewer.runId)).not.toContain("PM-LESSON");
  });

  it("the PM's Runs read the PM's lessons and everyone's, and nothing for Implementers or Reviewers", async () => {
    const { prompt } = await building();

    for (const runId of ["run-1", "run-2", "run-3"]) {
      expect(prompt(runId)).toContain("PM-LESSON");
      expect(prompt(runId)).toContain("UNTAGGED-LESSON");
      expect(prompt(runId)).not.toContain("BACKEND-LESSON");
      expect(prompt(runId)).not.toContain("REVIEWER-LESSON");
    }
  });

  it("a lesson's bookkeeping lines stay out of the prompt", async () => {
    const { prompt } = await building();
    expect(prompt("run-4")).not.toContain("- Learned:");
  });

  it("a Brain with no lessons leaves the prompt as it was", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports);
    await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TARGET_REPO });

    expect(ports.agentRunner.runs[0]!.request.prompt).not.toContain("Lessons from the Brain");
  });
});

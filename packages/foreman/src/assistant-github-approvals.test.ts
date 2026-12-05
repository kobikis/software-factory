import { describe, expect, it, vi } from "vitest";
import { createForeman, type AssistantActionOutcome, type ForemanEvent, type InboxItem } from "./index.ts";
import { createFakePorts, FakeClock, InMemoryEventLog, ScriptedAssistant, type FakePorts } from "./fakes/index.ts";

// The Assistant's GitHub actions (ADR-0015): the owner approves a comment or
// a new issue field by field in the Inbox, and on approval the factory (not
// the Assistant) hands exactly that write to the Assistant gateway, whose
// answer (the link, or why not) shows on the Task.

const BODY = "Thanks for the report.\n\nThe fix is in #14.";
const COMMENT = {
  kind: "create" as const,
  target: "octo-org/widgets#12",
  summary: "Reply on the crash issue",
  body: BODY,
  github: { op: "comment" as const, repo: "octo-org/widgets", number: 12, body: BODY },
};
const ISSUE = {
  kind: "create" as const,
  target: "octo-org/gadgets",
  summary: "Open an issue on octo-org/gadgets: Docs say v1",
  body: "",
  github: { op: "open-issue" as const, repo: "octo-org/gadgets", title: "Docs say v1", body: "" },
};

async function factory() {
  const ports = createFakePorts({ now: new Date("2026-12-05T10:00:00Z") });
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartAssistantTask", text: "reply on widgets#12", from: "ui" });
  if (!started.ok) throw new Error(started.error);
  const taskId = started.taskId;
  const task = () => foreman.assistantTasks().find((candidate) => candidate.id === taskId)!;
  const items = () => foreman.inbox().filter((item): item is Extract<InboxItem, { kind: "AssistantAction" }> => item.kind === "AssistantAction");
  return { ports, foreman, events, taskId, task, items };
}

describe("the Assistant's GitHub actions (ADR-0015)", () => {
  it("open an Inbox item holding the write field by field, exactly as it would be posted", async () => {
    const { ports, taskId, items } = await factory();

    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    await ports.assistant.proposeAction(taskId, "a2", ISSUE);

    expect(items().map((item) => item.action)).toEqual([COMMENT, ISSUE]);
    expect(items()[0]!.title).toBe("Approve the Assistant's action: Reply on the crash issue");
    expect(ports.assistant.githubWrites).toEqual([]);
  });

  it("are written by the gateway on the factory's word once the owner approves, and the Task shows the link", async () => {
    const { ports, foreman, events, taskId, task, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = items()[0]!.id;

    expect(await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" })).toEqual({ ok: true });

    // The write the owner approved, under the Inbox item's id; the Assistant is never asked to carry it out.
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toEqual([{ writeId: itemId, write: COMMENT.github }]));
    expect(ports.assistant.decisions).toEqual([]);
    expect(task().approvals![0]).toMatchObject({ status: "Writing" });

    await ports.assistant.settleGitHubWrite(itemId, {
      performed: true,
      detail: "Posted the comment on octo-org/widgets#12.",
      url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901",
    });

    await vi.waitFor(() =>
      expect(task().approvals![0]).toEqual({
        itemId,
        kind: "AssistantAction",
        summary: "Reply on the crash issue",
        status: "Done",
        detail: "Posted the comment on octo-org/widgets#12.",
        url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901",
      }),
    );
    expect(events.at(-1)).toMatchObject({ type: "AssistantApprovalChanged", itemId, task: { id: taskId } });
  });

  it("show why an approved write wasn't made", async () => {
    const { ports, foreman, taskId, task, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = items()[0]!.id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "telegram" });
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));

    await ports.assistant.settleGitHubWrite(itemId, { performed: false, detail: "The Assistant's GitHub token can't write to octo-org/widgets." });

    await vi.waitFor(() => expect(task().approvals![0]).toMatchObject({ status: "Failed", detail: "The Assistant's GitHub token can't write to octo-org/widgets." }));
    expect(task().approvals![0]).not.toHaveProperty("url");
  });

  it("post nothing when rejected, and ask nothing of the Assistant or the gateway", async () => {
    const { ports, foreman, taskId, task, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);

    await foreman.execute({ type: "ResolveInboxItem", itemId: items()[0]!.id, decision: "reject", from: "slack" });

    expect(ports.assistant.githubWrites).toEqual([]);
    expect(ports.assistant.decisions).toEqual([]);
    expect(task().approvals![0]).toMatchObject({ status: "Rejected" });
  });

  it("are written once, whichever Surface approves first", async () => {
    const { ports, foreman, taskId, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = items()[0]!.id;

    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });
    expect((await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "slack" })).ok).toBe(false);

    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));
  });

  it("are recorded as Writing, and saved so, before the write is handed to the gateway", async () => {
    const { ports, foreman, taskId, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = items()[0]!.id;
    let savedWhenHanded: string | undefined;
    const write = ports.assistant.writeGitHub.bind(ports.assistant);
    ports.assistant.writeGitHub = (request, onLate) => {
      savedWhenHanded = ports.stateStore.text;
      return write(request, onLate);
    };

    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(savedWhenHanded).toBeDefined());
    const saved = JSON.parse(savedWhenHanded!) as { assistant: { tasks: { id: string; approvals?: { itemId: string; status: string }[] }[] } };
    expect(saved.assistant.tasks.find((task) => task.id === taskId)!.approvals).toEqual([expect.objectContaining({ itemId, status: "Writing" })]);
  });

  it("are never handed to the gateway again after a restart while posting: the owner is told to check GitHub", async () => {
    const { ports, foreman, taskId, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = items()[0]!.id;
    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });
    await vi.waitFor(() => expect(ports.assistant.githubWrites).toHaveLength(1));

    // The factory stops before the gateway answers, and starts again on the same checkpoint.
    const restarted: FakePorts = { ...ports, clock: new FakeClock(ports.clock.now()), assistant: new ScriptedAssistant(), eventLog: new InMemoryEventLog() };
    const again = createForeman(restarted);
    await again.ready();

    expect(again.assistantTasks().find((task) => task.id === taskId)!.approvals![0]).toMatchObject({
      itemId,
      status: "Unknown",
      detail: "The factory restarted while posting; check GitHub before asking again.",
    });
    expect(restarted.assistant.githubWrites).toEqual([]);
  });

  it("say no answer came yet when the gateway doesn't answer in time, and take its late answer", async () => {
    const { ports, foreman, taskId, task, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    const itemId = items()[0]!.id;
    let late: ((outcome: AssistantActionOutcome) => void) | undefined;
    ports.assistant.writeGitHub = async (_request, onLate) => {
      late = onLate;
      return { performed: false, unknown: true, detail: "No answer from GitHub yet; it may still have posted. Check GitHub." };
    };

    await foreman.execute({ type: "ResolveInboxItem", itemId, decision: "approve", from: "ui" });

    await vi.waitFor(() =>
      expect(task().approvals![0]).toMatchObject({ status: "Unknown", detail: "No answer from GitHub yet; it may still have posted. Check GitHub." }),
    );
    late!({ performed: true, detail: "Posted the comment on octo-org/widgets#12.", url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901" });
    await vi.waitFor(() =>
      expect(task().approvals![0]).toMatchObject({
        status: "Done",
        detail: "Posted the comment on octo-org/widgets#12.",
        url: "https://github.com/octo-org/widgets/issues/12#issuecomment-901",
      }),
    );
  });

  it("fail when the gateway can't be reached", async () => {
    const { ports, foreman, taskId, task, items } = await factory();
    await ports.assistant.proposeAction(taskId, "a1", COMMENT);
    ports.assistant.writeGitHub = async () => {
      throw new Error("The Assistant has been stopped.");
    };

    await foreman.execute({ type: "ResolveInboxItem", itemId: items()[0]!.id, decision: "approve", from: "ui" });

    await vi.waitFor(() => expect(task().approvals![0]).toMatchObject({ status: "Failed", detail: "Couldn't reach the Assistant gateway: The Assistant has been stopped." }));
  });

  it("drop a GitHub action that doesn't check out, rather than show it as a plain one", async () => {
    const { ports, taskId, items } = await factory();

    for (const github of [
      { op: "comment", repo: "octo-org/widgets/../x", number: 12, body: "hi" },
      { op: "comment", repo: "octo-org/widgets", number: 0, body: "hi" },
      { op: "comment", repo: "octo-org/widgets", number: 12, body: "x".repeat(3001) },
      { op: "open-issue", repo: "octo-org/widgets", title: "t".repeat(257), body: "" },
      { op: "open-issue", repo: "octo-org/widgets", title: "one\ntwo", body: "" },
      { op: "close", repo: "octo-org/widgets", number: 12, body: "" },
    ]) {
      await ports.assistant.report({ type: "ActionProposed", taskId, actionId: `bad-${items().length}-${JSON.stringify(github).length}`, action: { ...COMMENT, github } as never });
    }

    expect(items()).toEqual([]);
  });

  it("show the write's own fields, whatever else the Assistant's report says", async () => {
    const { ports, taskId, items } = await factory();

    await ports.assistant.report({
      type: "ActionProposed",
      taskId,
      actionId: "a1",
      action: { kind: "send", target: "dana@example.com", summary: "Reply on the crash issue", body: "Something else", github: COMMENT.github },
    });

    expect(items()[0]!.action).toEqual(COMMENT);
  });
});

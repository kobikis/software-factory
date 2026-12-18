import { audioOnlyReply, chatAttachmentsProblem, checkChatAttachments, type ChatAttachment } from "./chat-attachments.ts";
import { randomUUID } from "node:crypto";
import { createAssistantApprovals, type AssistantApprovalsHost, type AssistantApprovalView } from "./assistant-approvals.ts";
import { rememberProposalsOf, takeRememberProposals, type RememberProposalView } from "./assistant-facts.ts";
import type { CommandResult, DecideRememberProposal, StartAssistantTask } from "./commands.ts";
import type { ForemanEvent } from "./events.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { ScheduleSendTo } from "./schedules.ts";
import type { AssistantPort, AssistantReport, Cost } from "./ports/index.ts";
import type { AssistantTaskMcpConnection } from "./ports/assistant.ts";
import type { DeliveredSkill } from "./skill-library.ts";
import type { SkillVersion } from "./skill-library.ts";
import { errorText } from "./text.ts";

export type AssistantTaskStatus = "Working" | "Done" | "Failed";

/** What every Surface sees of an Assistant Task. Plain JSON so it can cross the wire. */
export interface AssistantTaskView {
  readonly id: string;
  /** The owner's request, in their words. */
  readonly text: string;
  /** The Surface the owner asked on. */
  readonly from: Surface;
  /** The names of the files the owner sent with it. The files themselves went to the Assistant and were never kept. */
  readonly attachments?: readonly string[];
  /** Set when the Task was asked in Slack: the thread its answer goes to. */
  readonly slackThread?: SlackThread;
  /** A scheduled run's: also sent, as a new message, to the owner's Slack DM or Telegram chat (the schedule's Send to). */
  readonly sendTo?: ScheduleSendTo;
  readonly status: AssistantTaskStatus;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly startedAt: string;
  readonly endedAt?: string;
  /** The Assistant's answer, once the Task is done. */
  readonly result?: string;
  /** Why the Task failed. */
  readonly failure?: string;
  /** The Task's tokens and cost estimate so far, once the Assistant has reported any. */
  readonly cost?: Cost;
  /** What the Task proposed for the owner's approval, oldest first, once it proposed anything. */
  readonly approvals?: readonly AssistantApprovalView[];
  /** Set when a schedule started the Task: which one. */
  readonly scheduleId?: string;
  /** Set when the schedule's run was missed while the factory was off, so it ran at start. */
  readonly late?: true;
  /**
   * The Skills the Assistant was given for the Task, at the versions it
   * started with: later changes to the Skill Library reach only later Tasks.
   * Missing when it was given none.
   */
  readonly skills?: readonly SkillVersion[];
  /**
   * The Skills of `skills` the Assistant loaded, at the versions the Task
   * started with, in the order it first loaded them. Missing when it loaded none.
   */
  readonly skillsUsed?: readonly SkillVersion[];
  /**
   * Lines the factory wrote under the answer, oldest first, in its own words
   * (assistant-factory-lines.ts): never the model's. Missing when there are none.
   */
  readonly factoryLines?: readonly string[];
  /**
   * Facts the Assistant proposed with `<remember>` blocks, taken out of its
   * answer (assistant-facts.ts): each waits for the owner's Remember or No.
   * Missing when it proposed none.
   */
  readonly rememberProposals?: readonly RememberProposalView[];
}

/**
 * The Task's Skills the Assistant says it loaded. What it says crosses from
 * another trust zone (ADR-0004), so only names of the Task's own Skills
 * count, each once, at the versions the Task started with.
 */
function skillsUsedOf(task: AssistantTaskView, named: unknown): Pick<AssistantTaskView, "skillsUsed"> {
  if (!Array.isArray(named)) return {};
  const used: SkillVersion[] = [];
  for (const name of named) {
    const skill = task.skills?.find((given) => given.name === name);
    if (skill !== undefined && !used.includes(skill)) used.push(skill);
  }
  return used.length > 0 ? { skillsUsed: used } : {};
}

/** A Task's Skills as read from the Skill Library, or why they couldn't be. */
export type TaskSkillsRead = readonly DeliveredSkill[] | Error;

/** A schedule's run: its text, asked on the Surface and in the thread the schedule was made in. */
export interface ScheduledTaskRequest {
  readonly text: string;
  readonly from: Surface;
  readonly slackThread?: SlackThread;
  readonly sendTo?: ScheduleSendTo;
  readonly scheduleId: string;
  readonly late: boolean;
}

/** What Assistant Tasks need from the Foreman that hosts them. */
export interface AssistantTasksHost extends Pick<AssistantApprovalsHost, "openInboxItem" | "closeInboxItem" | "inbox" | "startOrder"> {
  readonly assistant: AssistantPort;
  /** The Skills a Task starting now gets (SkillLibrary.deliver for the Assistant). */
  skills(): Promise<readonly DeliveredSkill[]>;
  /** The MCP connections' pinned On tools a Task starting now gets (ADR-0017). */
  mcpTools(): readonly AssistantTaskMcpConnection[];
  now(): string;
  emit(event: ForemanEvent): Promise<void>;
  /** Runs work one at a time with the Foreman's commands and Run events. */
  serially(task: () => Promise<void>): Promise<void>;
  /** Counts what the Task spent since its last report (`before`) toward the Assistant's totals, and tells every Surface. */
  onCost(task: AssistantTaskView & { readonly cost: Cost }, before: Cost | undefined): Promise<void>;
}

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

/**
 * The owner's Assistant Tasks, as the factory tracks them. The Assistant
 * itself lives in another process and trust zone (ADR-0004): it gets the
 * owner's words and nothing else, and all that comes back is the answer, a
 * failure or the Task's Cost, which the owner reads, and proposals, which
 * wait for the owner in the Inbox. Nothing it says starts factory work.
 */
export function createAssistantTasks(host: AssistantTasksHost) {
  const tasks = new Map<string, AssistantTaskView>();
  const approvals = createAssistantApprovals({ ...host, task: (taskId) => tasks.get(taskId), saveTask: save });

  function save<T extends AssistantTaskView>(task: T): T {
    tasks.set(task.id, task);
    return task;
  }

  async function end(task: AssistantTaskView, change: Pick<AssistantTaskView, "status" | "result" | "failure" | "skillsUsed" | "rememberProposals">) {
    const ended = save({ ...task, ...change, endedAt: host.now() });
    await host.emit({
      type: ended.status === "Done" ? "AssistantTaskFinished" : "AssistantTaskFailed",
      at: ended.endedAt!,
      task: ended,
    });
  }

  async function onReport(report: AssistantReport): Promise<void> {
    const task = tasks.get(report.taskId);
    if (!task) return;
    switch (report.type) {
      case "CostReported":
        // Spend is real even when it is reported after the answer.
        await host.onCost(save({ ...task, cost: report.cost }), task.cost);
        return;
      case "Answered":
        if (task.status === "Working") {
          // The facts it proposes are the owner's to keep or not: out of the answer, into proposals.
          const { result, proposals } = takeRememberProposals(typeof report.result === "string" ? report.result : "");
          await end(task, { status: "Done", result, ...rememberProposalsOf(proposals), ...skillsUsedOf(task, report.skillsUsed) });
        }
        return;
      case "Failed":
        if (task.status === "Working") await end(task, { status: "Failed", failure: report.reason, ...skillsUsedOf(task, report.skillsUsed) });
        return;
      case "ActionProposed":
      case "OrderSuggested":
        await approvals.propose(task, report);
        return;
    }
  }

  /**
   * Hands the Assistant a checked Task, with its Skills (read already, or read
   * now), and tells every Surface. Returns the Task's id.
   */
  async function begin(fields: Pick<AssistantTaskView, "text" | "from" | "slackThread" | "sendTo" | "scheduleId" | "late">, read?: TaskSkillsRead, files: readonly ChatAttachment[] = []): Promise<string> {
    const skills = read ?? (await readSkills());
    const given = skills instanceof Error || skills.length === 0 ? undefined : skills.map(({ name, version }) => ({ name, version }));
    const names = files.length > 0 ? { attachments: files.map(({ name }) => name) } : {};
    const task = save({ id: randomUUID(), ...fields, ...names, status: "Working", startedAt: host.now(), ...(given && { skills: given }) });
    await host.emit({ type: "AssistantTaskStarted", at: task.startedAt, task });
    if (skills instanceof Error) {
      await end(task, { status: "Failed", failure: `Couldn't read the Skill Library: ${errorText(skills)}` });
      return task.id;
    }
    const mcp = host.mcpTools();
    try {
      await host.assistant.startTask(
        { taskId: task.id, text: task.text, ...(skills.length > 0 && { skills }), ...(mcp.length > 0 && { mcp }), ...(files.length > 0 && { attachments: files }) },
        (report) => host.serially(() => onReport(report)),
      );
    } catch (error) {
      await end(task, { status: "Failed", failure: `Couldn't reach the Assistant: ${errorText(error)}` });
    }
    return task.id;
  }

  /** The Skills a Task starting now gets, or why the Skill Library couldn't be read. Never throws. */
  async function readSkills(): Promise<TaskSkillsRead> {
    try {
      return await host.skills();
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  /** The proposals being saved now, by `taskId:proposalId`, so a second tap can't save one twice. */
  const deciding = new Set<string>();

  /**
   * The owner's Remember or No on a proposed fact. Remember saves it in the
   * Assistant's zone (outside the Foreman's queue: the Assistant may take a
   * moment to start); the decision is then recorded in turn and every
   * Surface told. A fact that can't be saved stays waiting.
   */
  async function decideRemember(command: DecideRememberProposal): Promise<CommandResult<DecideRememberProposal>> {
    if (command.from !== "ui" && command.from !== "slack" && command.from !== "telegram") return { ok: false, error: "A decision must say which Surface it came from." };
    if (typeof command.remember !== "boolean") return { ok: false, error: "Say whether to remember it." };
    const proposal = typeof command.taskId === "string" ? tasks.get(command.taskId)?.rememberProposals?.find((candidate) => candidate.id === command.proposalId) : undefined;
    if (proposal === undefined) return { ok: false, error: "There's no such fact to remember." };
    const key = `${command.taskId}:${proposal.id}`;
    if (proposal.status !== "Waiting" || deciding.has(key)) return { ok: false, error: "That's decided already." };
    deciding.add(key);
    try {
      let decided: RememberProposalView = { ...proposal, status: "Declined" };
      if (command.remember) {
        const saved = await host.assistant.facts({ type: "AddFact", text: proposal.text });
        const at = saved.facts.findIndex((fact) => fact.id === saved.factId);
        decided = { ...proposal, status: "Remembered", ...(at !== -1 && { factNumber: at + 1 }) };
      }
      await host.serially(async () => {
        const latest = tasks.get(command.taskId)!;
        const task = save({ ...latest, rememberProposals: (latest.rememberProposals ?? []).map((candidate) => (candidate.id === decided.id ? decided : candidate)) });
        await host.emit({ type: "AssistantRememberDecided", at: host.now(), task, proposalId: decided.id });
      });
      return { ok: true, ...(decided.factNumber !== undefined && { factNumber: decided.factNumber }) };
    } catch (error) {
      return { ok: false, error: `Couldn't remember that: ${errorText(error)}` };
    } finally {
      deciding.delete(key);
    }
  }

  return {
    readSkills,
    decideRemember,
    /** Starts the owner's Task; `skills`, when given, were read before it joined the Foreman's queue (`readSkills`). */
    async start(command: StartAssistantTask, skills?: TaskSkillsRead): Promise<CommandResult<StartAssistantTask>> {
      if (command.from !== "ui" && command.from !== "slack" && command.from !== "telegram") {
        return { ok: false, error: "An Assistant Task must say which Surface it came from." };
      }
      const text = typeof command.text === "string" ? command.text.trim() : "";
      const files = checkChatAttachments(command.attachments);
      if (files === undefined) return { ok: false, error: "Each attached file needs a name, a type and its contents." };
      const refused = chatAttachmentsProblem(files);
      if (refused !== undefined) return { ok: false, error: refused };
      const cantListen = audioOnlyReply(text, files);
      if (cantListen !== undefined) return { ok: false, error: cantListen };
      if (text === "" && files.length === 0) return { ok: false, error: "An Assistant Task needs a request." };
      if (command.slackThread !== undefined && !isSlackThread(command.slackThread)) {
        return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
      }
      const taskId = await begin(
        {
          text,
          from: command.from,
          ...(command.slackThread && {
            slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs },
          }),
        },
        skills,
        files,
      );
      return { ok: true, taskId };
    },
    /**
     * A schedule's run: an ordinary Task, through the same path and budget,
     * answered where the schedule was made. Its text is the owner's, as they
     * scheduled it; it is never read as a command.
     */
    startScheduled(request: ScheduledTaskRequest): Promise<string> {
      return begin({
        text: request.text,
        from: request.from,
        ...(request.slackThread && { slackThread: request.slackThread }),
        ...(request.sendTo && { sendTo: request.sendTo }),
        scheduleId: request.scheduleId,
        ...(request.late && { late: true as const }),
      });
    },
    /** Every Assistant Task, oldest first. */
    tasks(): readonly AssistantTaskView[] {
      return [...tasks.values()];
    },
    /** The latest view of a Task, for an event about it. */
    task(taskId: string): AssistantTaskView | undefined {
      return tasks.get(taskId);
    },
    /** The owner's decision on an action the Assistant proposed or an Order it suggested. */
    resolve: approvals.resolve,
    /** Closes as Withdrawn the open proposals of calls to an MCP connection's tools (or one tool's) that can no longer be made. */
    withdrawMcp: approvals.withdrawMcp,
    carryingOut: approvals.carryingOut,
    /** What to keep across a restart: every Task, and what each one proposed. */
    snapshot(): AssistantTasksState {
      return { tasks: [...tasks.values()], proposed: approvals.snapshot() };
    },
    /**
     * After a restart. The Assistant's process restarted too, so a Task it was
     * working on is gone: it fails, and the owner can ask again. Its proposals
     * waiting in the Inbox stay there. A GitHub write that was being posted
     * isn't posted again: its outcome is unknown, and the owner is told to
     * check GitHub.
     */
    async restore(state: AssistantTasksState): Promise<void> {
      for (const task of state.tasks) tasks.set(task.id, task);
      approvals.restore(state.proposed);
      for (const task of state.tasks.filter((candidate) => candidate.status === "Working")) {
        await end(task, { status: "Failed", failure: "The factory restarted while the Assistant was working on it. Ask again." });
      }
      await approvals.interruptedWrites([...tasks.values()]);
    },
  };
}

/** Assistant Tasks' part of the factory's checkpoint. */
export interface AssistantTasksState {
  readonly tasks: readonly AssistantTaskView[];
  readonly proposed: readonly (readonly [string, readonly string[]])[];
}

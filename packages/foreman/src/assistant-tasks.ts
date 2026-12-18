import { audioOnlyReply, chatAttachmentsProblem, checkChatAttachments, type ChatAttachment } from "./chat-attachments.ts";
import { randomUUID } from "node:crypto";
import { createAssistantApprovals, type AssistantApprovalsHost, type AssistantApprovalView } from "./assistant-approvals.ts";
import { rememberProposalsOf, takeRememberProposals, type RememberProposalView } from "./assistant-facts.ts";
import { withFactoryLine } from "./assistant-factory-lines.ts";
import { ASSISTANT_PROGRESS_EVENT_MS, STOPPED_LOOKING_LINE, withProgress } from "./assistant-task-progress.ts";
import type { WatchedTaskRequest } from "./watches.ts";
import type { CommandResult, DecideRememberProposal, StartAssistantTask } from "./commands.ts";
import type { ForemanEvent } from "./events.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { ScheduleSendTo } from "./schedules.ts";
import type { AssistantPort, AssistantReport, Cost } from "./ports/index.ts";
import type { AssistantChecklistItem, AssistantTaskMcpConnection } from "./ports/assistant.ts";
import type { DeliveredSkill } from "./skill-library.ts";
import type { SkillVersion } from "./skill-library.ts";
import type { TrackedSeries } from "./tracked-values.ts";
import { errorText } from "./text.ts";
import { conversationBusy, conversationOf, earlierTurns, pickConversation } from "./assistant-conversations.ts";
import type { AssistantTaskRead } from "./ports/assistant.ts";

/** Queued: the owner wrote while a Task of the same conversation was at work; it starts once that one is answered. */
export type AssistantTaskStatus = "Queued" | "Working" | "Done" | "Failed";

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
  /** Set when an "ask the Assistant" watch's firing started the Task (spec #262): which watch. */
  readonly watchId?: string;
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
   * The conversation the Task belongs to (assistant-conversations.ts): the id
   * of its first Task. Missing on a Task from before conversations, which is
   * one on its own.
   */
  readonly conversationId?: string;
  /** The Assistant said the Task read the owner's private data: later turns of its conversation start as having read it (ADR-0017). */
  readonly readPrivate?: true;
  /** The Assistant said the Task read untrusted content: later turns get its answer fenced as untrusted. */
  readonly external?: true;
  /** The Assistant didn't remember the Task (memory was paused): it is carried only while its conversation is in use. */
  readonly unremembered?: true;
  /** The owner made the Assistant forget it: it leaves its conversation's context too. */
  readonly forgotten?: true;
  /**
   * The MCP connections whose On tools the Assistant was refused in this
   * Task because it had read private data (ADR-0017, #257), each once: every
   * Surface adds a line under the answer saying each was skipped, and where
   * to allow it (`mcpSkippedText`). Missing when none was.
   */
  readonly skippedConnections?: readonly string[];
  /**
   * What it did as it worked, its latest ASSISTANT_STEPS_KEPT steps, oldest
   * first (assistant-task-progress.ts): each a tool's name and arguments in
   * one line, never what it found. Missing until it reports one.
   */
  readonly steps?: readonly AssistantTaskStep[];
  /** How many steps it reported in all, kept ones or not. */
  readonly stepCount?: number;
  /** The checklist it keeps on a long job, as it last stood. Missing when it kept none. */
  readonly checklist?: readonly AssistantChecklistItem[];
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

/** One step of a Task's work: when the factory heard of it, and what it was, in one line. */
export interface AssistantTaskStep {
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
  readonly text: string;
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

/** What the Assistant said the Task read, as the Task keeps it: only `true` counts. */
function readOf(read: AssistantTaskRead | undefined): Pick<AssistantTaskView, "readPrivate" | "external" | "unremembered"> {
  if (typeof read !== "object" || read === null) return {};
  return {
    ...(read.private === true && { readPrivate: true as const }),
    ...(read.external === true && { external: true as const }),
    ...(read.unremembered === true && { unremembered: true as const }),
  };
}

/**
 * The connections the Assistant says it was refused after a private read.
 * What it says crosses from another trust zone, so only names of the
 * connections the Task was given count, each once.
 */
function skippedOf(given: ReadonlySet<string> | undefined, named: unknown): Pick<AssistantTaskView, "skippedConnections"> {
  if (!Array.isArray(named) || given === undefined) return {};
  const skipped = [...new Set(named.filter((name): name is string => typeof name === "string" && given.has(name)))];
  return skipped.length > 0 ? { skippedConnections: skipped } : {};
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
  /** What the schedule tracks so far, as the run is given it (spec #261). */
  readonly tracked?: readonly TrackedSeries[];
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
  /** Why a queued message can't start now (the factory is draining), or undefined when it can. */
  refusesNewTasks?(): string | undefined;
  /**
   * Takes the tracked values out of a scheduled run's answer and keeps them
   * on its schedule (spec #261): the answer without them, and the factory's
   * Tracked line for each series that got a value.
   */
  takeTracked?(task: AssistantTaskView, answer: string): Promise<{ readonly answer: string; readonly lines: readonly string[] }>;
  /**
   * Takes the to-dos out of a Task's answer and adds them to the owner's list
   * (spec #263): the answer without them, and the factory line saying how many.
   */
  takeTodos?(task: AssistantTaskView, answer: string): Promise<{ readonly answer: string; readonly line?: string }>;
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
  /** The files of queued messages, held until each one's Task starts. Only their names are kept on the Task. */
  const waiting = new Map<string, readonly ChatAttachment[]>();
  /** When each working Task's last AssistantTaskProgressed went out, in ms, so there is at most one every ASSISTANT_PROGRESS_EVENT_MS. */
  const progressedAt = new Map<string, number>();
  /** The names of the MCP connections each working Task was given. */
  const givenConnections = new Map<string, ReadonlySet<string>>();
  const approvals = createAssistantApprovals({ ...host, task: (taskId) => tasks.get(taskId), saveTask: save });

  function save<T extends AssistantTaskView>(task: T): T {
    tasks.set(task.id, task);
    return task;
  }

  async function end(
    task: AssistantTaskView,
    change: Pick<AssistantTaskView, "status" | "result" | "failure" | "skillsUsed" | "skippedConnections" | "rememberProposals" | "readPrivate" | "external" | "unremembered">,
    { next = true, stoppedLooking = false }: { readonly next?: boolean; readonly stoppedLooking?: boolean } = {},
  ) {
    progressedAt.delete(task.id);
    givenConnections.delete(task.id);
    const changed = { ...task, ...change, endedAt: host.now() };
    // The factory's own line under the answer when the Task made all its lookups.
    const ended = save(stoppedLooking && changed.status === "Done" ? withFactoryLine(changed, STOPPED_LOOKING_LINE) : changed);
    await host.emit({
      type: ended.status === "Done" ? "AssistantTaskFinished" : "AssistantTaskFailed",
      at: ended.endedAt!,
      task: ended,
    });
    if (next) await startQueued(conversationOf(ended));
  }

  /** The oldest message queued in the conversation, once its Task before it is answered: it starts now, with that answer among its earlier turns. */
  async function startQueued(conversationId: string): Promise<void> {
    const queued = [...tasks.values()].find((task) => task.status === "Queued" && conversationOf(task) === conversationId);
    if (queued === undefined) return;
    const files = waiting.get(queued.id) ?? [];
    waiting.delete(queued.id);
    const refused = host.refusesNewTasks?.();
    if (refused !== undefined) {
      await end(queued, { status: "Failed", failure: refused });
      return;
    }
    await begin(queued, undefined, files, queued.id);
  }

  async function onReport(report: AssistantReport): Promise<void> {
    const task = tasks.get(report.taskId);
    if (!task) return;
    switch (report.type) {
      case "CostReported":
        // Spend is real even when it is reported after the answer.
        await host.onCost(save({ ...task, cost: report.cost }), task.cost);
        return;
      case "Progressed": {
        if (task.status !== "Working") return;
        const at = host.now();
        const progressed = withProgress(task, report, at);
        if (progressed === undefined) return;
        save(progressed);
        // Every step is kept; the event goes out at most once every few seconds, with the Task as it stands.
        const last = progressedAt.get(task.id);
        const ms = Date.parse(at);
        if (last !== undefined && ms - last < ASSISTANT_PROGRESS_EVENT_MS) return;
        progressedAt.set(task.id, ms);
        await host.emit({ type: "AssistantTaskProgressed", at, task: progressed });
        return;
      }
      case "Answered": {
        if (task.status !== "Working") return;
        // The to-dos in the answer go on the owner's list, and a factory line says how many (spec #263).
        const taken = (await host.takeTodos?.(task, report.result)) ?? { answer: report.result };
        // The facts it proposes are the owner's to keep or not: out of the answer, into proposals.
        const { result, proposals } = takeRememberProposals(typeof taken.answer === "string" ? taken.answer : "");
        // A scheduled run's tracked values go on its schedule, with a Tracked line for each (spec #261).
        const tracked = (await host.takeTracked?.(task, result)) ?? { answer: result, lines: [] };
        await end(
          tracked.lines.reduce(withFactoryLine, taken.line === undefined ? task : withFactoryLine(task, taken.line)),
          {
            status: "Done",
            result: tracked.answer,
            ...rememberProposalsOf(proposals),
            ...skillsUsedOf(task, report.skillsUsed),
            ...skippedOf(givenConnections.get(task.id), report.skippedConnections),
            ...readOf(report.read),
          },
          { stoppedLooking: report.stoppedLooking === true },
        );
        return;
      }
      case "Failed":
        if (task.status === "Working") {
          await end(task, {
            status: "Failed",
            failure: report.reason,
            ...skillsUsedOf(task, report.skillsUsed),
            ...skippedOf(givenConnections.get(task.id), report.skippedConnections),
            ...readOf(report.read),
          });
        }
        return;
      case "ActionProposed":
      case "OrderSuggested":
        await approvals.propose(task, report);
        return;
    }
  }

  /**
   * Hands the Assistant a checked Task, with its Skills (read already, or read
   * now) and its conversation's earlier turns, and tells every Surface.
   * Returns the Task's id.
   */
  async function begin(
    fields: Pick<AssistantTaskView, "text" | "from" | "slackThread" | "sendTo" | "scheduleId" | "late" | "conversationId" | "watchId">,
    read?: TaskSkillsRead,
    files: readonly ChatAttachment[] = [],
    id: string = randomUUID(),
    tracked?: readonly TrackedSeries[],
  ): Promise<string> {
    const skills = read ?? (await readSkills());
    const given = skills instanceof Error || skills.length === 0 ? undefined : skills.map(({ name, version }) => ({ name, version }));
    const names = files.length > 0 ? { attachments: files.map(({ name }) => name) } : {};
    const conversationId = fields.conversationId ?? id;
    const task = save({ id, ...fields, conversationId, ...names, status: "Working", startedAt: host.now(), ...(given && { skills: given }) });
    await host.emit({ type: "AssistantTaskStarted", at: task.startedAt, task });
    if (skills instanceof Error) {
      await end(task, { status: "Failed", failure: `Couldn't read the Skill Library: ${errorText(skills)}` });
      return task.id;
    }
    const mcp = host.mcpTools();
    // A scheduled run is a conversation of its own: it has no earlier turns.
    const earlier = earlierTurns([...tasks.values()], conversationId, host.now());
    givenConnections.set(task.id, new Set(mcp.map((connection) => connection.name)));
    try {
      await host.assistant.startTask(
        {
          taskId: task.id,
          text: task.text,
          ...(skills.length > 0 && { skills }),
          ...(mcp.length > 0 && { mcp }),
          ...(files.length > 0 && { attachments: files }),
          ...(earlier !== undefined && { earlier }),
          ...(tracked && { tracked }),
        },
        (report) => host.serially(() => onReport(report)),
      );
    } catch (error) {
      await end(task, { status: "Failed", failure: `Couldn't reach the Assistant: ${errorText(error)}` });
    }
    return task.id;
  }

  /** The owner's message to a conversation whose Task is still at work: it waits, files and all, and starts once that Task is answered. */
  async function queue(fields: Pick<AssistantTaskView, "text" | "from" | "slackThread"> & { readonly conversationId: string }, files: readonly ChatAttachment[]): Promise<string> {
    const names = files.length > 0 ? { attachments: files.map(({ name }) => name) } : {};
    const task = save({ id: randomUUID(), ...fields, ...names, status: "Queued", startedAt: host.now() });
    if (files.length > 0) waiting.set(task.id, files);
    await host.emit({ type: "AssistantTaskQueued", at: task.startedAt, task });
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
      const slackThread = command.slackThread && { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs };
      const picked = pickConversation([...tasks.values()], { from: command.from, ...(slackThread && { slackThread }), conversation: command.conversation }, host.now());
      if ("error" in picked) return { ok: false, error: picked.error };
      const fields = { text, from: command.from, ...(slackThread && { slackThread }) };
      const { conversationId } = picked;
      if (conversationId !== undefined && conversationBusy([...tasks.values()], conversationId)) {
        return { ok: true, taskId: await queue({ ...fields, conversationId }, files), queued: true };
      }
      const taskId = await begin({ ...fields, ...(conversationId !== undefined && { conversationId }) }, skills, files);
      return { ok: true, taskId };
    },
    /**
     * A schedule's run: an ordinary Task, through the same path and budget,
     * answered where the schedule was made. Its text is the owner's, as they
     * scheduled it; it is never read as a command.
     */
    startScheduled(request: ScheduledTaskRequest): Promise<string> {
      return begin(
        {
          text: request.text,
          from: request.from,
          ...(request.slackThread && { slackThread: request.slackThread }),
          ...(request.sendTo && { sendTo: request.sendTo }),
          scheduleId: request.scheduleId,
          ...(request.late && { late: true as const }),
        },
        undefined,
        [],
        undefined,
        request.tracked ?? [],
      );
    },
    /**
     * An "ask the Assistant" watch's firing (spec #262): an ordinary Task,
     * through the same path and budget, answered where the watch was made.
     * Its text is the owner's instruction and the item's id, written by the
     * factory; it is never read as a command.
     */
    startWatched(request: WatchedTaskRequest): Promise<string> {
      return begin({
        text: request.text,
        from: request.from,
        ...(request.slackThread && { slackThread: request.slackThread }),
        watchId: request.watchId,
      });
    },
    /** Every Assistant Task, oldest first. */
    tasks(): readonly AssistantTaskView[] {
      return [...tasks.values()];
    },
    /**
     * The owner made the Assistant forget a Task (by its memory entry id,
     * `task:<id>`) or everything: those Tasks leave their conversations'
     * context too.
     */
    forgotten(entryId: string | "everything"): void {
      for (const task of tasks.values()) {
        if (task.forgotten !== true && (entryId === "everything" || entryId === `task:${task.id}`)) save({ ...task, forgotten: true });
      }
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
      for (const task of state.tasks.filter((candidate) => candidate.status === "Queued")) {
        await end(task, { status: "Failed", failure: "The factory restarted before the Assistant got to it. Ask again." }, { next: false });
      }
      for (const task of state.tasks.filter((candidate) => candidate.status === "Working")) {
        await end(task, { status: "Failed", failure: "The factory restarted while the Assistant was working on it. Ask again." }, { next: false });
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

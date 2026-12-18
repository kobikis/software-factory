import type { AssistantTaskView, SkillDraftRequest } from "./assistant-tasks.ts";
import { withFactoryLine } from "./assistant-factory-lines.ts";
import type { CommandResult, DecideSkillOffer, ResolveInboxItem, SaveAsSkill } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { AssistantSkillItem } from "./inbox.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { ScheduleView } from "./schedules.ts";
import { skillContentHash, type SkillLibrary, type SkillVersion } from "./skill-library.ts";
import {
  asksForSkill,
  skillAddedLine,
  skillDraftedLine,
  skillDraftPrompt,
  skillDraftRefusedLine,
  SKILL_DRAFT_LIMITS,
  SKILL_SUGGESTION_RUNS,
  takeSkillDraft,
  useSkillText,
  type SkillDraftView,
  type SkillOfferView,
} from "./skill-drafts.ts";

/** What proposed Skills need from the Foreman that hosts them. */
export interface AssistantSkillProposalsHost extends Pick<ForemanContext, "openInboxItem" | "closeInboxItem"> {
  readonly skills: Pick<SkillLibrary, "add" | "setEnabled">;
  task(taskId: string): AssistantTaskView | undefined;
  tasks(): readonly AssistantTaskView[];
  /** Saves a Task's newer view and tells every Surface (AssistantSkillOfferChanged). */
  changeTask(task: AssistantTaskView): Promise<void>;
  /** Starts a Task that drafts a Skill, asking the Assistant `prompt`; returns its id. */
  startSkillDraft(fields: Pick<AssistantTaskView, "text" | "from" | "slackThread" | "sendTo"> & { readonly skillDraft: SkillDraftView }, draft: SkillDraftRequest): Promise<string>;
  schedule(scheduleId: string): ScheduleView | undefined;
  switchSchedule(scheduleId: string, text: string): Promise<CommandResult>;
  /** Why no Task may start now (the factory drains), or undefined. */
  refusesTasks(): string | undefined;
}

function isSurface(value: unknown): value is Surface {
  return value === "ui" || value === "slack" || value === "telegram";
}

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Proposed Assistant skills (spec #266, #264). The owner says `save as
 * skill` under an answer, or a schedule's 5th good run suggests it, and an
 * ordinary Assistant Task drafts a SKILL.md. The draft is the model's: the
 * factory checks it (skill-drafts.ts) and opens a Proposed Assistant Skill
 * Inbox item showing it whole. Approving adds it to Assistant skills
 * through the Skill Library's own add path, enabled, and for a schedule's
 * suggestion offers to switch the schedule to it; rejecting drops it.
 * Nothing reaches the library, or a schedule, without the owner.
 */
export function createAssistantSkillProposals(host: AssistantSkillProposalsHost) {
  /** Starts a drafting Task from a Task's request and answer. */
  function draft(source: AssistantTaskView, request: string, fields: Pick<AssistantTaskView, "text" | "from" | "slackThread" | "sendTo">, name?: string, scheduleId?: string): Promise<string> {
    const skillDraft: SkillDraftView = { sourceTaskId: source.id, ...(name !== undefined && { name }), ...(scheduleId !== undefined && { scheduleId }) };
    const prompt = skillDraftPrompt({ request, answer: source.result ?? "", ...(name !== undefined && { name }) });
    // The answer may have been written after a private read, or after reading external content: the draft starts as having read it too (ADR-0017).
    return host.startSkillDraft({ ...fields, skillDraft }, { prompt, readPrivate: source.readPrivate === true, external: source.external === true });
  }

  /**
   * The suggestion a schedule's run gets, if this good run is its 5th (or
   * later) and it has had none: only for a schedule that uses no Skill, by
   * its text or by what its runs loaded.
   */
  function suggestion(task: AssistantTaskView, skillsUsed: readonly SkillVersion[] | undefined): SkillOfferView | undefined {
    if (task.scheduleId === undefined || (skillsUsed?.length ?? 0) > 0) return undefined;
    const schedule = host.schedule(task.scheduleId);
    if (schedule === undefined || asksForSkill(schedule.text)) return undefined;
    const runs = host.tasks().filter((candidate) => candidate.scheduleId === schedule.id && candidate.id !== task.id);
    if (runs.some((run) => run.skillOffer?.kind === "draft" || (run.skillsUsed?.length ?? 0) > 0)) return undefined;
    const good = runs.filter((run) => run.status === "Done").length + 1;
    if (good < SKILL_SUGGESTION_RUNS) return undefined;
    return { kind: "draft", status: "Waiting", scheduleId: schedule.id, scheduleNumber: schedule.number };
  }

  /** A drafting Task's answer: its draft out, checked, and proposed in the Inbox or refused, with the factory's line saying which. */
  async function proposeDraft(task: AssistantTaskView & { readonly skillDraft: SkillDraftView }, answer: string): Promise<{ answer: string; line: string }> {
    const taken = takeSkillDraft(answer, task.skillDraft.name);
    if (!taken.checked.ok) return { answer: taken.answer, line: skillDraftRefusedLine(taken.checked.error) };
    const { name, description, text } = taken.checked.draft;
    const scheduleId = task.skillDraft.scheduleId;
    await host.openInboxItem({
      kind: "AssistantSkill",
      title: `Proposed Assistant Skill: ${name}`,
      taskId: task.id,
      name,
      description,
      skill: text,
      ...(scheduleId !== undefined && { scheduleId }),
    });
    return { answer: taken.answer, line: skillDraftedLine(name) };
  }

  return {
    async onAnswer(task: AssistantTaskView, answer: string, skillsUsed: readonly SkillVersion[] | undefined) {
      if (task.skillDraft !== undefined) return proposeDraft({ ...task, skillDraft: task.skillDraft }, answer);
      const offer = suggestion(task, skillsUsed);
      return { answer, ...(offer !== undefined && { skillOffer: offer }) };
    },

    /** `save as skill [name]`: a Task drafts a Skill from the named Task's request and answer. */
    async saveAsSkill(command: SaveAsSkill): Promise<CommandResult<SaveAsSkill>> {
      if (!isSurface(command.from)) return { ok: false, error: "Saving as a Skill must say which Surface it came from." };
      if (command.slackThread !== undefined && !isSlackThread(command.slackThread)) return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
      if (command.name !== undefined && (typeof command.name !== "string" || !KEBAB.test(command.name) || command.name.length > SKILL_DRAFT_LIMITS.name)) {
        return { ok: false, error: "A Skill's name is lowercase letters, digits and hyphens, like flight-check, at most 64 characters." };
      }
      const source = typeof command.taskId === "string" ? host.task(command.taskId) : undefined;
      if (source === undefined) return { ok: false, error: "There's no such answer to save as a Skill." };
      if (source.skillDraft !== undefined) return { ok: false, error: "That Task drafts a Skill already." };
      if (source.status === "Working") return { ok: false, error: "That Task hasn't answered yet: save it as a Skill once it has." };
      if (source.status === "Failed" || source.result === undefined) return { ok: false, error: "That Task failed, so there's no answer to save as a Skill." };
      const refused = host.refusesTasks();
      if (refused !== undefined) return { ok: false, error: refused };
      const taskId = await draft(
        source,
        source.text,
        {
          text: command.name === undefined ? "save as skill" : `save as skill ${command.name}`,
          from: command.from,
          ...(command.slackThread !== undefined && { slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs } }),
        },
        command.name,
      );
      return { ok: true, taskId };
    },

    /** The owner's yes or no on a Task's offer: Draft it / No on a schedule's suggestion, Switch / Keep it once its Skill is added. */
    async decideOffer(command: DecideSkillOffer): Promise<CommandResult<DecideSkillOffer>> {
      if (!isSurface(command.from)) return { ok: false, error: "A decision must say which Surface it came from." };
      if (typeof command.accept !== "boolean") return { ok: false, error: "Say yes or no." };
      const task = typeof command.taskId === "string" ? host.task(command.taskId) : undefined;
      const offer = task?.skillOffer;
      if (task === undefined || offer === undefined) return { ok: false, error: "There's no such offer." };
      if (offer.status !== "Waiting") return { ok: false, error: "That's decided already." };
      if (!command.accept) {
        await host.changeTask({ ...task, skillOffer: { ...offer, status: "Declined" } });
        return { ok: true };
      }
      if (offer.kind === "switch") {
        const switched = await host.switchSchedule(offer.scheduleId, useSkillText(offer.name ?? ""));
        if (!switched.ok) return switched;
        await host.changeTask({ ...task, skillOffer: { ...offer, status: "Accepted" } });
        return { ok: true };
      }
      const refused = host.refusesTasks();
      if (refused !== undefined) return { ok: false, error: refused };
      // The schedule's own text, as the owner wrote it, is what the Skill learns to answer.
      const request = host.schedule(offer.scheduleId)?.text ?? task.text;
      // Decided first, so the drafting Task's events find it decided.
      const decided = { ...task, skillOffer: { ...offer, status: "Accepted" as const } };
      await host.changeTask(decided);
      const fields = { text: "save as skill", from: task.from, ...(task.slackThread && { slackThread: task.slackThread }), ...(task.sendTo && { sendTo: task.sendTo }) };
      const draftTaskId = await draft(task, request, fields, undefined, offer.scheduleId);
      await host.changeTask({ ...(host.task(task.id) ?? decided), skillOffer: { ...decided.skillOffer, draftTaskId } });
      return { ok: true, taskId: draftTaskId };
    },

    /**
     * The owner's decision on a Proposed Assistant Skill. Approve adds it to
     * Assistant skills through the library's add path (an upload of the one
     * SKILL.md, at the content hash shown), then enables it; the item stays
     * open, saying why, when the library refuses it.
     */
    async resolve(item: AssistantSkillItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      if (command.decision === "reject") {
        await host.closeInboxItem(item, { outcome: "Rejected", from: command.from });
        return { ok: true };
      }
      const files = [{ path: "SKILL.md", bytes: new TextEncoder().encode(item.skill) }];
      const added = await host.skills.add("assistant", { kind: "upload", files, hash: skillContentHash(files) });
      if (!added.ok) return { ok: false, error: added.error };
      const enabled = await host.skills.setEnabled("assistant", added.skill.name, true);
      await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
      const task = host.task(item.taskId);
      if (task !== undefined) {
        const line = enabled.ok ? skillAddedLine(added.skill.name) : `Added ${added.skill.name} to Assistant skills, but couldn't enable it: ${enabled.error}`;
        const schedule = item.scheduleId === undefined ? undefined : host.schedule(item.scheduleId);
        const offer: SkillOfferView | undefined =
          schedule === undefined ? undefined : { kind: "switch", status: "Waiting", scheduleId: schedule.id, scheduleNumber: schedule.number, name: added.skill.name };
        await host.changeTask({ ...withFactoryLine(task, line), ...(offer !== undefined && { skillOffer: offer }) });
      }
      return { ok: true };
    },
  };
}

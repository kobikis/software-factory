import { randomUUID } from "node:crypto";
import type { ChangeWatch, CommandResult, ResolveInboxItem, WatchFromChat } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { WatchItem } from "./inbox.ts";
import type { SlackThread, Surface } from "./orders.ts";
import type { AssistantWatchCheck } from "./ports/index.ts";
import {
  cutText,
  itemText,
  parseWatchWords,
  WATCH_LIMITS,
  watchFiredText,
  watchTaskText,
  type WatchedItem,
  type WatchSource,
  type WatchThen,
} from "./watch-rules.ts";

/** Waiting for the owner's approval in the Inbox, Active (checked on every heartbeat), or Paused by the owner or by itself. */
export type WatchStatus = "Waiting" | "Active" | "Paused";

/**
 * What changed a watch, as WatchChanged says: the owner's decisions (a
 * rejected or deleted watch is gone), or a check that recorded what's there
 * (`baselined`), worked again after failing (`checked`), fired, failed, or
 * paused the watch (`auto-paused`).
 */
export type WatchChangeKind = "approved" | "rejected" | "paused" | "resumed" | "deleted" | "baselined" | "checked" | "fired" | "failed" | "auto-paused";

/** What every Surface sees of a watch. Plain JSON so it can cross the wire. */
export interface WatchView {
  readonly id: string;
  /** 1, 2, 3… in the order watches were made: how chat names one. */
  readonly number: number;
  readonly name: string;
  readonly source: WatchSource;
  readonly then: WatchThen;
  /** The Surface it was made on, where an "ask the Assistant" watch's Tasks answer. */
  readonly from: Surface;
  /** Set when made in Slack: the thread or DM its Tasks answer in. */
  readonly slackThread?: SlackThread;
  readonly status: WatchStatus;
  /** ISO-8601. */
  readonly createdAt: string;
  /** Set until its first check after approval (or resuming), which only records what's already there. */
  readonly baselinePending?: true;
  /** ISO-8601: its latest check that worked. */
  readonly lastCheckedAt?: string;
  /** Its latest firing: the item's title (untrusted, plain text) and the Task it started, if it asks the Assistant. */
  readonly lastFired?: { readonly at: string; readonly title: string; readonly taskId?: string };
  /** Its latest failed check. */
  readonly lastError?: { readonly at: string; readonly reason: string };
  /** Failed checks in a row; at WATCH_FAILURES_TO_PAUSE it pauses itself. */
  readonly failures?: number;
  /** Why it paused itself. */
  readonly pausedBecause?: string;
  /** How often it fired on one day (the owner's), and whether it said it's quiet until tomorrow. */
  readonly firedOn?: { readonly date: string; readonly count: number; readonly throttled?: true };
}

/** Watches' part of the factory's checkpoint: the watches, and what each has seen (never shown). */
export interface WatchesState {
  readonly watches: readonly WatchView[];
  readonly seen: Readonly<Record<string, readonly string[]>>;
  readonly nextNumber: number;
}

/** What an "ask the Assistant" watch's firing starts: an ordinary Assistant Task, answered where the watch was made. */
export interface WatchedTaskRequest {
  readonly text: string;
  readonly from: Surface;
  readonly slackThread?: SlackThread;
  readonly watchId: string;
}

export interface WatchesHost extends Pick<ForemanContext, "now" | "emit" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  /** The owner's IANA time zone: a watch's day, and a calendar event's time. */
  readonly timeZone: string;
  /** Starts an "ask the Assistant" firing's Task; returns its id. */
  startTask(request: WatchedTaskRequest): Promise<string>;
  /**
   * Whether an "ask the Assistant" firing may start its Task now: not while
   * the factory drains. Missing means always.
   */
  mayStartTasks?(): boolean;
  /** Tells the owner on every Surface: factory text, never a model's. */
  notify(text: string): Promise<void>;
}

/** The most watches the owner keeps at once. */
export const MAX_WATCHES = 20;
/** The most times one watch fires on one day. */
export const WATCH_FIRINGS_PER_DAY = 10;
/** Failed checks in a row after which a watch pauses itself. */
export const WATCH_FAILURES_TO_PAUSE = 10;
/** How many item keys a watch remembers, newest last. */
const SEEN_KEPT = 500;
/** The longest reason a failed check keeps. */
const REASON_LIMIT = 300;

function isSurface(value: unknown): value is Surface {
  return value === "ui" || value === "slack" || value === "telegram";
}

function isSlackThread(value: unknown): value is SlackThread {
  if (typeof value !== "object" || value === null) return false;
  const { channel, threadTs } = value as Record<string, unknown>;
  return typeof channel === "string" && channel !== "" && typeof threadTs === "string" && threadTs !== "";
}

function without<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const rest = { ...value };
  for (const key of keys) delete rest[key];
  return rest;
}

function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** "Tue 8 Dec at 11:00": a calendar event's start in the owner's time zone. */
function eventWhen(start: string, timeZone: string): string | undefined {
  const at = new Date(start);
  if (Number.isNaN(at.getTime())) return undefined;
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" }).format(at).replace(",", "");
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return `${day} at ${time}`;
}

/** What makes an item new for its watch: its id, and for a calendar event its start and title too, so a changed event is news. */
function seenKey(source: WatchSource, item: WatchedItem): string {
  return source.kind === "calendar" ? `${item.id}@${item.start ?? ""}#${item.title}` : item.id;
}

const optionalText = (value: unknown, limit: number) => (typeof value === "string" ? cutText(value, limit) : undefined);

/** One item as the Assistant's process reported it, read strictly: anything malformed is dropped. */
function readItem(value: unknown): WatchedItem | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, title, from, link, start } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || id.length > WATCH_LIMITS.itemId || typeof title !== "string") return undefined;
  const sender = optionalText(from, WATCH_LIMITS.itemText);
  return {
    id,
    title: itemText(title),
    ...(sender !== undefined && { from: itemText(sender) }),
    ...(typeof link === "string" && /^https:\/\//.test(link) && link.length <= 500 && { link }),
    ...(typeof start === "string" && !Number.isNaN(Date.parse(start)) && { start }),
  };
}

/** One watch's finding, read strictly; undefined when it isn't one. */
function readFinding(value: unknown): { watchId: string; items: WatchedItem[] } | { watchId: string; failed: string } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { watchId, items, failed } = value as Record<string, unknown>;
  if (typeof watchId !== "string") return undefined;
  if (typeof failed === "string") return { watchId, failed: cutText(failed.replace(/\s+/g, " ").trim(), REASON_LIMIT) || "The check failed." };
  if (!Array.isArray(items)) return undefined;
  const read = items
    .slice(0, WATCH_LIMITS.itemsPerCheck)
    .map(readItem)
    .filter((item) => item !== undefined);
  return { watchId, items: read };
}

/**
 * The owner's watches (spec #262): "tell me when X happens", checked on the
 * Assistant's heartbeat with no model. The owner asks for one in chat; it
 * waits for approval in the Inbox, like a schedule asked for in chat. Only
 * the owner's commands make one: nothing the Assistant says or reads
 * crosses as a watch (ADR-0004). The factory keeps what each has seen, so
 * each item fires once; the first check after approval only records
 * what's there. A firing tells the owner in factory words, or starts an
 * ordinary Assistant Task with the owner's instruction and the item's id.
 */
export function createWatches(host: WatchesHost) {
  const watches = new Map<string, WatchView>();
  const seen = new Map<string, readonly string[]>();
  let nextNumber = 1;

  function save(watch: WatchView): WatchView {
    watches.set(watch.id, watch);
    return watch;
  }

  function forget(watch: WatchView): void {
    watches.delete(watch.id);
    seen.delete(watch.id);
  }

  function find(name: unknown): WatchView | undefined {
    if (typeof name !== "string") return undefined;
    const byId = watches.get(name);
    if (byId) return byId;
    const number = /^#?(\d+)$/.exec(name.trim());
    return number ? [...watches.values()].find((watch) => watch.number === Number(number[1])) : undefined;
  }

  function itemOf(watch: WatchView): WatchItem | undefined {
    return host.inbox().find((item): item is WatchItem => item.kind === "Watch" && item.watchId === watch.id);
  }

  async function changed(watch: WatchView, change: WatchChangeKind): Promise<void> {
    await host.emit({ type: "WatchChanged", at: host.now(), watch, change });
  }

  /** Active again, from what's there at its next check. */
  const restarted = (watch: WatchView): WatchView => save({ ...without(watch, "pausedBecause", "failures"), status: "Active", baselinePending: true });

  async function fire(watch: WatchView, item: WatchedItem, at: string): Promise<WatchView> {
    if (watch.then.kind === "tell") {
      const when = item.start !== undefined ? eventWhen(item.start, host.timeZone) : undefined;
      await host.notify(watchFiredText(watch.name, item, when));
      return { ...watch, lastFired: { at, title: item.title } };
    }
    const taskId = await host.startTask({
      text: watchTaskText(watch.source, watch.then.instruction, item),
      from: watch.from,
      ...(watch.slackThread && { slackThread: watch.slackThread }),
      watchId: watch.id,
    });
    return { ...watch, lastFired: { at, title: item.title, taskId } };
  }

  async function failed(watch: WatchView, reason: string, at: string): Promise<void> {
    const failures = (watch.failures ?? 0) + 1;
    const counted = { ...watch, failures, lastError: { at, reason } };
    if (failures < WATCH_FAILURES_TO_PAUSE) {
      await changed(save(counted), "failed");
      return;
    }
    const paused = save({ ...without(counted, "baselinePending"), status: "Paused", pausedBecause: `Its check failed ${failures} times in a row: ${reason}` });
    await host.notify(
      `Watch '${watch.name}' paused itself: its check failed ${failures} times in a row (${reason}). Say \`watch resume ${watch.number}\` once it's fixed.`,
    );
    await changed(paused, "auto-paused");
  }

  async function found(watch: WatchView, items: readonly WatchedItem[], at: string): Promise<void> {
    const keys = items.map((item) => seenKey(watch.source, item));
    const known = seen.get(watch.id) ?? [];
    const checked: WatchView = { ...without(watch, "failures"), lastCheckedAt: at };
    if (watch.baselinePending) {
      seen.set(watch.id, keys.slice(-SEEN_KEPT));
      await changed(save(without(checked, "baselinePending")), "baselined");
      return;
    }
    const knownKeys = new Set(known);
    // Newest first as read, so the oldest new item fires first.
    const fresh = items.filter((_, at) => !knownKeys.has(keys[at]!)).toReversed();
    const recovered = (watch.failures ?? 0) > 0;
    // While the factory drains an ask watch starts no Task, and what it found stays new: its first check after the restart fires it.
    const waits = watch.then.kind === "ask" && fresh.length > 0 && host.mayStartTasks?.() === false;
    if (!waits) seen.set(watch.id, [...known.filter((key) => !keys.includes(key)), ...keys].slice(-SEEN_KEPT));
    if (fresh.length === 0 || waits) {
      save(checked);
      if (recovered) await changed(checked, "checked");
      return;
    }
    const today = localDate(new Date(at), host.timeZone);
    let current: WatchView = { ...checked, firedOn: watch.firedOn?.date === today ? watch.firedOn : { date: today, count: 0 } };
    for (const item of fresh) {
      const day = current.firedOn!;
      if (day.count >= WATCH_FIRINGS_PER_DAY) {
        if (!day.throttled) {
          await host.notify(
            `Watch '${watch.name}' fired ${WATCH_FIRINGS_PER_DAY} times today, so it stays quiet until tomorrow. \`watches\` lists it.`,
          );
          current = { ...current, firedOn: { ...day, throttled: true } };
        }
        continue;
      }
      current = await fire({ ...current, firedOn: { ...day, count: day.count + 1 } }, item, at);
    }
    await changed(save(current), "fired");
  }

  return {
    /** The owner's chat words after `watch`: read with no model, and it always waits for their approval in the Inbox. */
    async fromChat(command: WatchFromChat): Promise<CommandResult<WatchFromChat>> {
      if (!isSurface(command.from)) return { ok: false, error: "A watch must say which Surface it came from." };
      if (typeof command.words !== "string") return { ok: false, error: "A watch needs words saying where to look and what to do." };
      if (command.slackThread !== undefined && !isSlackThread(command.slackThread)) return { ok: false, error: "A Slack thread needs a channel and a thread ts." };
      const parsed = parseWatchWords(command.words);
      if ("error" in parsed) return { ok: false, error: parsed.error };
      if (watches.size >= MAX_WATCHES) return { ok: false, error: `There are ${MAX_WATCHES} watches already. Delete one first.` };
      const watch = save({
        id: randomUUID(),
        number: nextNumber++,
        name: parsed.name,
        source: parsed.source,
        then: parsed.then,
        from: command.from,
        ...(isSlackThread(command.slackThread) && { slackThread: { channel: command.slackThread.channel, threadTs: command.slackThread.threadTs } }),
        status: "Waiting",
        createdAt: host.now(),
      });
      await host.emit({ type: "WatchCreated", at: watch.createdAt, watch });
      await host.openInboxItem({
        kind: "Watch",
        title: `Approve a watch: ${watch.name}`,
        watchId: watch.id,
        name: watch.name,
        source: watch.source,
        then: watch.then,
        from: watch.from,
      });
      return { ok: true, watchId: watch.id };
    },
    async change(command: ChangeWatch): Promise<CommandResult<ChangeWatch>> {
      if (!isSurface(command.from)) return { ok: false, error: "A change to a watch must say which Surface it came from." };
      const watch = find(command.watchId);
      if (!watch) return { ok: false, error: "There is no such watch." };
      switch (command.change) {
        case "delete": {
          const item = itemOf(watch);
          if (item) await host.closeInboxItem(item, { outcome: "Withdrawn", from: command.from, comment: "The watch was deleted." });
          forget(watch);
          await changed(watch, "deleted");
          return { ok: true, watchId: watch.id };
        }
        case "pause":
        case "resume": {
          if (watch.status === "Waiting") return { ok: false, error: "That watch waits for your approval in the Inbox." };
          if (command.change === "pause") {
            if (watch.status !== "Paused") await changed(save({ ...without(watch, "baselinePending"), status: "Paused" }), "paused");
            return { ok: true, watchId: watch.id };
          }
          // From now on: what came while it was paused doesn't fire.
          if (watch.status !== "Active") await changed(restarted(watch), "resumed");
          return { ok: true, watchId: watch.id };
        }
        default:
          return { ok: false, error: "A watch can be paused, resumed or deleted." };
      }
    },
    /** The owner's decision on a watch asked for in chat: approve has it checked from the next heartbeat, reject drops it. */
    async resolve(item: WatchItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      const watch = watches.get(item.watchId);
      if (watch?.status !== "Waiting") {
        await host.closeInboxItem(item, { outcome: "Withdrawn", comment: "The watch is gone." });
        return { ok: false, error: "That watch is gone." };
      }
      if (command.decision === "reject") {
        await host.closeInboxItem(item, { outcome: "Rejected", from: command.from });
        forget(watch);
        await changed(watch, "rejected");
        return { ok: true };
      }
      await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
      await changed(restarted(watch), "approved");
      return { ok: true };
    },
    /** What the next heartbeat checks: every Active watch. */
    checks(): readonly AssistantWatchCheck[] {
      return [...watches.values()].filter((watch) => watch.status === "Active").map((watch) => ({ watchId: watch.id, source: watch.source }));
    },
    /**
     * What a heartbeat's watches found, as the Assistant's process said it:
     * read strictly, and only for watches that are still Active. Runs in
     * the Foreman's queue.
     */
    async checked(findings: unknown): Promise<void> {
      if (!Array.isArray(findings)) return;
      const at = host.now();
      for (const value of findings) {
        const finding = readFinding(value);
        const watch = finding && watches.get(finding.watchId);
        if (!finding || watch?.status !== "Active") continue;
        if ("failed" in finding) await failed(watch, finding.failed, at);
        else await found(watch, finding.items, at);
      }
    },
    /** Every watch, in the order they were made. */
    all(): readonly WatchView[] {
      return [...watches.values()];
    },
    snapshot(): WatchesState {
      return { watches: [...watches.values()], seen: Object.fromEntries(seen), nextNumber };
    },
    restore(state: WatchesState | undefined): void {
      if (!state) return;
      for (const watch of state.watches) save(watch);
      for (const [id, keys] of Object.entries(state.seen ?? {})) if (watches.has(id) && Array.isArray(keys)) seen.set(id, keys);
      nextNumber = Math.max(state.nextNumber, ...state.watches.map((watch) => watch.number + 1), 1);
    },
  };
}

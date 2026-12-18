import { randomUUID } from "node:crypto";
import type { ForemanEvent } from "./events.ts";
import type { AssistantHeartbeatReport, AssistantPort, AssistantWatchCheck, Clock, Timer } from "./ports/index.ts";
import { errorText } from "./text.ts";

/**
 * When the Assistant checks in: every `everyMinutes`, and for the digest at
 * `digestAt` on weekdays, both in the owner's `timeZone`.
 */
export interface AssistantHeartbeatSchedule {
  readonly everyMinutes: number;
  /** "08:00", 24-hour. */
  readonly digestAt: string;
  /** An IANA time zone, e.g. "Asia/Jerusalem". */
  readonly timeZone: string;
}

/** The factory's heartbeat when the server runs it: every 30 minutes, with the digest at 08:00 on weekdays. */
export function defaultAssistantHeartbeat(timeZone: string): AssistantHeartbeatSchedule {
  return { everyMinutes: 30, digestAt: "08:00", timeZone };
}

/** Something the Assistant tells the owner unasked, on every Surface. Plain JSON so it can cross the wire. */
export interface AssistantNotice {
  readonly id: string;
  /**
   * The morning digest, urgent news from a heartbeat, a one-off word from the factory (after an upgrade, say),
   * or a watch's firing (spec #262): factory text holding an item's subject and sender, shown as plain text.
   */
  readonly kind: "Digest" | "Urgent" | "Notice" | "Watch";
  readonly text: string;
  /** ISO-8601 timestamp from the Foreman's clock. */
  readonly at: string;
}

/** How many notices the Foreman keeps for Surfaces that connect later. */
const KEPT_NOTICES = 50;
const WEEKDAYS = new Set(["Mon", "Tue", "Wed", "Thu", "Fri"]);

/** The weekday and minutes into the day of `at` in the time zone. */
function localTime(at: Date, timeZone: string): { weekday: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((candidate) => candidate.type === type)!.value;
  return { weekday: part("weekday"), minutes: Number(part("hour")) * 60 + Number(part("minute")) };
}

/** The first weekday `time` in the time zone that is after `after`. */
export function nextDigestAt(after: Date, time: string, timeZone: string): Date {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  const target = hours * 60 + minutes;
  const now = localTime(after, timeZone);
  // Today's `time` as if the day had no clock change, then a day at a time.
  let candidate = new Date(after.getTime() + (target - now.minutes) * 60_000 - (after.getTime() % 60_000));
  for (let day = 0; day < 9; day += 1, candidate = new Date(candidate.getTime() + 24 * 3_600_000)) {
    // Correct for a clock change between `after` and the candidate.
    const local = localTime(candidate, timeZone);
    const shifted = new Date(candidate.getTime() + (target - local.minutes) * 60_000);
    if (shifted.getTime() > after.getTime() && WEEKDAYS.has(localTime(shifted, timeZone).weekday)) return shifted;
  }
  throw new Error(`No weekday ${time} in ${timeZone}.`);
}

/**
 * The Assistant's notices: posted to every Surface (as an event), and the
 * latest kept for Surfaces that connect later and across a restart.
 */
export function createAssistantNotices(host: { now(): string; emit(event: ForemanEvent): Promise<void> }) {
  const notices: AssistantNotice[] = [];
  return {
    async post(kind: AssistantNotice["kind"], text: string): Promise<void> {
      const notice: AssistantNotice = { id: randomUUID(), kind, text, at: host.now() };
      notices.push(notice);
      notices.splice(0, notices.length - KEPT_NOTICES);
      await host.emit({ type: "AssistantNoticePosted", at: notice.at, notice });
    },
    /** The latest notices, oldest first. */
    all(): readonly AssistantNotice[] {
      return [...notices];
    },
    /** Puts back the notices kept before a restart, so Surfaces that connect later still see them. */
    restore(kept: readonly AssistantNotice[]): void {
      notices.splice(0, notices.length, ...kept.slice(-KEPT_NOTICES));
    },
  };
}

export interface AssistantHeartbeatHost {
  readonly assistant: AssistantPort;
  /** Posts what the heartbeat has to tell the owner (`createAssistantNotices`). */
  post(kind: AssistantNotice["kind"], text: string): Promise<void>;
  readonly clock: Clock;
  now(): string;
  emit(event: ForemanEvent): Promise<void>;
  /** Runs work one at a time with the Foreman's commands and Run events. */
  serially(task: () => Promise<void>): Promise<void>;
  /** Has the Assistant gateway list every MCP connection's tools again, catching tools changed since the owner pinned them (ADR-0017). */
  checkMcpConnections?(): Promise<void>;
  /** Whether the owner wants the morning digest (Settings); on unless it says no. Off, the digest time is a plain check-in. */
  digestOn?(): boolean;
  /** The factory's own section under the digest (the open to-dos, spec #263), if it has one. */
  digestTodos?(): string | undefined;
  /** The owner's Active watches, checked with each heartbeat (spec #262). */
  watchChecks?(): readonly AssistantWatchCheck[];
  /** What the heartbeat's watches found, as the Assistant's process reported it (unread: the host reads it strictly). Runs in the Foreman's queue. */
  watched?(findings: unknown): Promise<void>;
}

/**
 * The Assistant's heartbeat (ADR-0004): on the Foreman's clock it asks the
 * Assistant, in its own process, to check the owner's connectors. At the
 * digest time on weekdays the Assistant's digest goes to every Surface; at
 * any other heartbeat the owner hears nothing unless something is urgent.
 * With each, the Assistant gateway lists the MCP connections' tools again
 * (no MCP tool is called).
 */
export function createAssistantHeartbeat(host: AssistantHeartbeatHost, schedule: AssistantHeartbeatSchedule) {
  let timer: Timer | undefined;
  const post = (kind: AssistantNotice["kind"], text: string) => host.post(kind, text);

  /** The digest with the factory's own section under it, if any: never from a model. */
  const withTodos = (text: string) => {
    const todos = host.digestTodos?.();
    return todos === undefined ? text : `${text}\n\n${todos}`;
  };
  const digestFailed = (reason: string) => post("Digest", withTodos(`The Assistant couldn't put together today's digest: ${reason}`));

  async function onReport(report: AssistantHeartbeatReport, digest: boolean): Promise<void> {
    if (report.type === "HeartbeatFailed") {
      if (digest) await digestFailed(report.reason);
      else console.error(`The Assistant's heartbeat failed: ${report.reason}`);
      return;
    }
    if (digest && report.digest !== undefined) await post("Digest", withTodos(report.digest));
    if (report.urgent.length > 0) await post("Urgent", report.urgent.join("\n"));
    if (report.watched !== undefined) await host.watched?.(report.watched);
  }

  async function beat(digest: boolean): Promise<void> {
    scheduleNext();
    const mcp = host.checkMcpConnections?.().catch((error: unknown) => console.error("The factory couldn't check the MCP connections with the heartbeat", error));
    try {
      const watches = host.watchChecks?.() ?? [];
      await host.assistant.heartbeat(
        { heartbeatId: randomUUID(), at: host.now(), digest, timeZone: schedule.timeZone, ...(watches.length > 0 && { watches }) },
        (report) => host.serially(() => onReport(report, digest)),
      );
    } catch (error) {
      if (digest) await host.serially(() => digestFailed(errorText(error)));
      else console.error("The factory couldn't reach the Assistant for its heartbeat", error);
    }
    await mcp;
  }

  function scheduleNext(): void {
    const now = host.clock.now();
    const digestAt = nextDigestAt(now, schedule.digestAt, schedule.timeZone).getTime();
    const checkAt = now.getTime() + schedule.everyMinutes * 60_000;
    const at = Math.min(digestAt, checkAt);
    timer = host.clock.setTimer(at - now.getTime(), () => beat(at === digestAt && (host.digestOn?.() ?? true)));
  }

  return {
    start(): void {
      if (!timer) scheduleNext();
    },
  };
}

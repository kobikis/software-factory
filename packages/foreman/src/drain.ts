import type { CancelDrain, CommandResult, Drain, DrainOrigin } from "./commands.ts";
import type { ForemanEvent } from "./events.ts";
import { plural } from "./text.ts";

/**
 * Drain, then restart (spec #175 change 9): while the factory drains, no new
 * Run or Assistant Task starts; the ones at work finish normally. When none
 * is left the factory exits for launchd to start it again, and the next
 * factory carries on from its checkpoint, so no Run is cut off. A drain lasts
 * only while this process does: it is never checkpointed.
 */
export interface DrainView {
  /** ISO-8601, when the owner asked for it. */
  readonly since: string;
  /** Runs still at work. A Run waiting on the owner keeps its session across the restart, so it isn't counted. */
  readonly runs: number;
  /** Assistant Tasks still at work. */
  readonly assistantTasks: number;
  /** Merge Gate local tests still running. */
  readonly localTests: number;
  /** Sandbox image builds (the Base image's or a repo's) still running. */
  readonly imageBuilds: number;
  /** Approved Assistant actions still being carried out, e.g. a GitHub write being posted. */
  readonly assistantActions: number;
  /** Set once nothing was at work and the factory exited to restart. */
  readonly restarting?: true;
}

/** What is at work now, as the drain waits for it. */
export type InFlight = Pick<DrainView, "runs" | "assistantTasks" | "localTests" | "imageBuilds" | "assistantActions">;

const IN_FLIGHT: readonly (keyof InFlight)[] = ["runs", "assistantTasks", "localTests", "imageBuilds", "assistantActions"];

/** Why the next Run waits while the factory drains, as each Order's conversation says. */
export const DRAIN_WAIT = "The factory restarts once the work in flight finishes, so the Order's next Run waits until it is back.";

/** Why an Assistant Task is refused while the factory drains. */
export const DRAIN_TASK_REFUSAL = "The factory is restarting once the work in flight finishes. Ask again when it is back.";

/** Why a drain is refused when this factory can't restart itself. */
export const DRAIN_UNAVAILABLE =
  "This factory isn't running as the always-on service, so it can't restart itself. Stop it and start it again the way you started it.";

/** What a drain waits for, in words: "Waiting for 2 Runs and 1 Assistant Task to finish." */
export function drainText(drain: DrainView): string {
  if (drain.restarting) return "Restarting: nothing is at work. The factory is back in about 10 seconds.";
  const waiting = [
    ...(drain.runs > 0 ? [plural(drain.runs, "Run")] : []),
    ...(drain.assistantTasks > 0 ? [plural(drain.assistantTasks, "Assistant Task")] : []),
    ...(drain.localTests > 0 ? [`${drain.localTests === 1 ? "a local tests run" : `${drain.localTests} local tests runs`}`] : []),
    ...(drain.imageBuilds > 0 ? [plural(drain.imageBuilds, "sandbox image build")] : []),
    ...(drain.assistantActions > 0 ? [plural(drain.assistantActions, "approved Assistant action")] : []),
  ];
  const list = waiting.length <= 1 ? waiting.join("") : `${waiting.slice(0, -1).join(", ")} and ${waiting.at(-1)}`;
  return `Waiting for ${list} to finish, then the factory restarts.`;
}

export interface DrainHost {
  now(): string;
  emit(event: ForemanEvent): Promise<void>;
  inFlight(): InFlight;
  /** Exits the process for launchd to start it again; none when the factory can't restart itself. */
  readonly exitForRestart?: () => void;
  /** The drain was cancelled: what waited may start now. */
  resume(): Promise<void>;
}

/** Where a drain may come from: the web UI, or the owner's CLI on the Mac. */
const MAY_DRAIN: readonly DrainOrigin[] = ["ui", "cli"];

export function createDrain(host: DrainHost) {
  let drain: DrainView | undefined;

  async function changed(): Promise<void> {
    await host.emit({ type: "DrainChanged", at: host.now(), ...(drain && { drain }) });
  }

  /** Brings the counts up to date, and restarts once nothing is at work. Called after every step of the Foreman's. */
  async function settle(): Promise<void> {
    if (!drain || drain.restarting) return;
    const inFlight = host.inFlight();
    const counts = { ...drain, ...inFlight };
    const idle = IN_FLIGHT.every((key) => inFlight[key] === 0);
    const next: DrainView = idle ? { ...counts, restarting: true } : counts;
    if (!idle && IN_FLIGHT.every((key) => next[key] === drain![key])) return;
    drain = next;
    await changed();
    if (idle) {
      console.log("software-factory: nothing is at work, so the factory exits for launchd to start it again (Drain).");
      host.exitForRestart!();
    }
  }

  return {
    /** The drain under way, if the owner asked for one. */
    view(): DrainView | undefined {
      return drain;
    },
    draining(): boolean {
      return drain !== undefined;
    },
    /** Why no new Run may start now, or undefined when the factory isn't draining. */
    newRunsWait(): string | undefined {
      return drain ? DRAIN_WAIT : undefined;
    },
    settle,
    async start(command: Drain): Promise<CommandResult<Drain>> {
      if (!MAY_DRAIN.includes(command.from)) return { ok: false, error: "Only the web UI or npm run restart:drain on the Mac can restart the factory." };
      if (!host.exitForRestart) return { ok: false, error: DRAIN_UNAVAILABLE };
      if (!drain) {
        drain = { since: host.now(), ...host.inFlight() };
        await changed();
        await settle();
      }
      return { ok: true, drain };
    },
    async cancel(command: CancelDrain): Promise<CommandResult<CancelDrain>> {
      if (!MAY_DRAIN.includes(command.from)) return { ok: false, error: "Only the web UI or npm run restart:drain on the Mac can cancel a restart." };
      if (!drain) return { ok: true };
      if (drain.restarting) return { ok: false, error: "The factory is already restarting." };
      drain = undefined;
      await changed();
      await host.resume();
      return { ok: true };
    },
  };
}

export type DrainControl = ReturnType<typeof createDrain>;

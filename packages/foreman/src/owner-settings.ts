import type { BudgetState } from "./budget.ts";
import { withoutRetiredSettings, type SettingsChange } from "./settings.ts";

/** When the owner last changed each Setting, by its top-level name (`agentMode`, `models`, …), as ISO times. */
export type OwnerSettingsTimes = Readonly<Record<string, string>>;

/**
 * Owner Settings saved in another checkpoint, with when the owner changed
 * each. The server keeps canned and real agents' checkpoints apart, so a
 * choice made while running one (the agent mode, say) is carried into the
 * other at its next start (`ForemanOptions.carriedSettings`).
 */
export interface CarriedSettings {
  readonly change: SettingsChange;
  readonly at: OwnerSettingsTimes;
}

/** The Foreman's checkpoint in what a state file holds: with fakes in the world (canned agents, the fake tracker…) that is `{checkpoint, fakeWorld}` (`withFakeWorld`). */
export function checkpointIn(saved: unknown): unknown {
  return typeof saved === "object" && saved !== null && "checkpoint" in saved ? saved.checkpoint : saved;
}

/** What the owner changed on the Settings screen, from a checkpoint, as the Foreman takes it over at a restart: `applySettings` puts it over the Settings it starts with. */
export function savedOwnerSettings(checkpoint: unknown): SettingsChange {
  const { ownerSettings } = (checkpoint as { budget?: Partial<BudgetState> } | null | undefined)?.budget ?? {};
  return withoutRetiredSettings(ownerSettings ?? {});
}

/**
 * The owner's latest value of each of `fields` across saved checkpoints (as
 * the state store loaded them; anything unreadable is skipped): for each
 * field, the value from the checkpoint where the owner changed it last.
 * A field saved without a change time (checkpoints from before they were
 * kept) is left out.
 */
export function latestOwnerSettings(checkpoints: readonly unknown[], fields: readonly string[]): CarriedSettings {
  const change: Record<string, unknown> = {};
  const at: Record<string, string> = {};
  for (const checkpoint of checkpoints) {
    const budget = (checkpoint as { budget?: { ownerSettings?: unknown; ownerSettingsAt?: unknown } } | null | undefined)?.budget;
    if (typeof budget?.ownerSettings !== "object" || budget.ownerSettings === null) continue;
    const settings = budget.ownerSettings as Record<string, unknown>;
    const times = (typeof budget.ownerSettingsAt === "object" && budget.ownerSettingsAt !== null ? budget.ownerSettingsAt : {}) as Record<string, unknown>;
    for (const field of fields) {
      if (!(field in settings)) continue;
      const when = typeof times[field] === "string" && !Number.isNaN(Date.parse(times[field] as string)) ? (times[field] as string) : undefined;
      if (when === undefined) continue;
      if (at[field] === undefined || Date.parse(when) > Date.parse(at[field]!)) {
        change[field] = settings[field];
        at[field] = when;
      }
    }
  }
  return { change: change as SettingsChange, at };
}

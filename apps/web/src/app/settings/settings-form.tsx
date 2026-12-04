"use client";

import type { ActedCheck, CodingHours, ModelRole, Settings, Weekday } from "@software-factory/foreman";
import { ACTED_CHECKS, MODEL_ROLES, WEEKDAYS } from "@software-factory/foreman/client";
import { useEffect, useState, type FormEvent } from "react";
import { sendCommand } from "../send-command";
import { useForemanOrders } from "../use-foreman-orders";

const MODEL_LABELS: Record<ModelRole, string> = {
  pm: "PM model",
  implementer: "Implementer model",
  reviewer: "Reviewer model",
  verifier: "Verifier model",
  supervisor: "Supervisor model",
};

const CHECK_LABELS: Record<ActedCheck, string> = {
  needs_human: "Needs the owner (asks a Question)",
  worker_stuck: "Stuck",
  work_off_track: "Off track",
  instructions_drift: "Ignoring the repo's agent instructions",
};

const DAY_LABELS: Record<Weekday, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

/** What the form holds: every field as typed, so the Foreman, not the form, judges what is valid. */
interface Draft {
  runBudgetUsd: string;
  orderCapUsd: string;
  monthlyCeilingUsd: string;
  maxConcurrentRuns: string;
  maxOpenOrdersPerRepo: string;
  models: Record<ModelRole, string>;
  codingHours: { days: Weekday[]; start: string; end: string; timeZone: string };
  supervisor: { enabled: boolean; thresholds: Record<ActedCheck, string>; graceMinutes: string };
}

function draftOf(settings: Settings): Draft {
  return {
    runBudgetUsd: String(settings.runBudgetUsd),
    orderCapUsd: String(settings.orderCapUsd),
    monthlyCeilingUsd: String(settings.monthlyCeilingUsd),
    maxConcurrentRuns: String(settings.maxConcurrentRuns),
    maxOpenOrdersPerRepo: String(settings.maxOpenOrdersPerRepo),
    models: { ...settings.models },
    codingHours: { ...settings.codingHours, days: [...settings.codingHours.days] },
    supervisor: {
      enabled: settings.supervisor.enabled,
      thresholds: Object.fromEntries(ACTED_CHECKS.map((check) => [check, String(settings.supervisor.thresholds[check])])) as Record<
        ActedCheck,
        string
      >,
      graceMinutes: String(settings.supervisor.graceMinutes),
    },
  };
}

const AMOUNTS = ["runBudgetUsd", "orderCapUsd", "monthlyCeilingUsd", "maxConcurrentRuns", "maxOpenOrdersPerRepo"] as const;

/**
 * Only what the owner edited since the form was filled or last saved, so
 * saving never undoes a change made meanwhile on another screen.
 */
function edits(base: Draft, draft: Draft): Record<string, unknown> {
  const change: Record<string, unknown> = {};
  for (const name of AMOUNTS) if (draft[name] !== base[name]) change[name] = Number(draft[name]);
  const models = Object.fromEntries(MODEL_ROLES.filter((role) => draft.models[role] !== base.models[role]).map((role) => [role, draft.models[role]]));
  if (Object.keys(models).length > 0) change.models = models;
  const hours: Record<string, unknown> = {};
  if (draft.codingHours.days.join() !== base.codingHours.days.join()) hours.days = draft.codingHours.days;
  for (const name of ["start", "end", "timeZone"] as const) {
    if (draft.codingHours[name] !== base.codingHours[name]) hours[name] = draft.codingHours[name];
  }
  if (Object.keys(hours).length > 0) change.codingHours = hours;
  const supervisor: Record<string, unknown> = {};
  if (draft.supervisor.enabled !== base.supervisor.enabled) supervisor.enabled = draft.supervisor.enabled;
  if (draft.supervisor.graceMinutes !== base.supervisor.graceMinutes) supervisor.graceMinutes = Number(draft.supervisor.graceMinutes);
  const thresholds = Object.fromEntries(
    ACTED_CHECKS.filter((check) => draft.supervisor.thresholds[check] !== base.supervisor.thresholds[check]).map((check) => [
      check,
      Number(draft.supervisor.thresholds[check]),
    ]),
  );
  if (Object.keys(thresholds).length > 0) supervisor.thresholds = thresholds;
  if (Object.keys(supervisor).length > 0) change.supervisor = supervisor;
  return change;
}

/** Edits the caps, the Run limit, the open-Order limit per Target Repo, the model per Role, Coding Hours and the Supervisor, starting from the Foreman's current Settings. */
export function SettingsForm() {
  const { settings, status } = useForemanOrders();
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const [base, setBase] = useState<Draft | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);

  // The first Settings to arrive fill the form; later changes don't overwrite the owner's typing.
  useEffect(() => {
    if (settings && !draft) {
      setDraft(draftOf(settings));
      setBase(draftOf(settings));
    }
  }, [settings, draft]);

  if (!draft) return <p className="status">{status === "Live" ? "No Settings." : "Loading…"}</p>;

  function supervise(change: Partial<Draft["supervisor"]>) {
    setDraft((current) => current && { ...current, supervisor: { ...current.supervisor, ...change } });
    setSaved(false);
  }

  function field(name: Exclude<keyof Draft, "models" | "codingHours" | "supervisor">, value: string) {
    setDraft((current) => current && { ...current, [name]: value });
    setSaved(false);
  }

  function model(role: ModelRole, value: string) {
    setDraft((current) => current && { ...current, models: { ...current.models, [role]: value } });
    setSaved(false);
  }

  function hours(change: Partial<CodingHours>) {
    setDraft((current) => current && { ...current, codingHours: { ...current.codingHours, ...change } as Draft["codingHours"] });
    setSaved(false);
  }

  function day(weekday: Weekday, on: boolean) {
    const days = draft!.codingHours.days.filter((candidate) => candidate !== weekday);
    hours({ days: on ? WEEKDAYS.filter((candidate) => candidate === weekday || days.includes(candidate)) : days });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !base) return;
    setSending(true);
    setError(null);
    setSaved(false);
    const result = await sendCommand({ type: "UpdateSettings", settings: edits(base, draft), from: "ui" });
    if (result.ok) {
      setSaved(true);
      setBase(draft);
    } else setError(result.error);
    setSending(false);
  }

  return (
    <form onSubmit={submit} aria-label="Settings" className="settings">
      <fieldset>
        <legend>Caps</legend>
        <label>
          Per-Run budget ($)
          <input type="number" step="any" value={draft.runBudgetUsd} onChange={(e) => field("runBudgetUsd", e.target.value)} />
        </label>
        <label>
          Default Order cap ($)
          <input type="number" step="any" value={draft.orderCapUsd} onChange={(e) => field("orderCapUsd", e.target.value)} />
        </label>
        <label>
          Monthly ceiling ($)
          <input
            type="number"
            step="any"
            value={draft.monthlyCeilingUsd}
            onChange={(e) => field("monthlyCeilingUsd", e.target.value)}
          />
        </label>
      </fieldset>
      <fieldset>
        <legend>Concurrency</legend>
        <label>
          Run limit
          <input
            type="number"
            step="1"
            value={draft.maxConcurrentRuns}
            onChange={(e) => field("maxConcurrentRuns", e.target.value)}
          />
        </label>
        <label>
          Open Orders per Target Repo
          <input
            type="number"
            step="1"
            value={draft.maxOpenOrdersPerRepo}
            onChange={(e) => field("maxOpenOrdersPerRepo", e.target.value)}
          />
        </label>
      </fieldset>
      <fieldset>
        <legend>Model per Role</legend>
        {MODEL_ROLES.map((role) => (
          <label key={role}>
            {MODEL_LABELS[role]}
            <input value={draft.models[role]} onChange={(e) => model(role, e.target.value)} autoComplete="off" />
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Coding Hours</legend>
        <p className="status">No new Run starts during Coding Hours; Runs already working finish.</p>
        <div className="days" role="group" aria-label="Coding Hours days">
          {WEEKDAYS.map((weekday) => (
            <label key={weekday}>
              <input
                type="checkbox"
                checked={draft.codingHours.days.includes(weekday)}
                onChange={(e) => day(weekday, e.target.checked)}
              />
              {DAY_LABELS[weekday]}
            </label>
          ))}
        </div>
        <label>
          From
          <input type="time" value={draft.codingHours.start} onChange={(e) => hours({ start: e.target.value })} />
        </label>
        <label>
          Until
          <input type="time" value={draft.codingHours.end} onChange={(e) => hours({ end: e.target.value })} />
        </label>
        <label>
          Time zone
          <input value={draft.codingHours.timeZone} onChange={(e) => hours({ timeZone: e.target.value })} autoComplete="off" />
        </label>
      </fieldset>
      <fieldset>
        <legend>Supervisor</legend>
        <p className="status">
          Every few minutes the Supervisor scores each working Run. Over a threshold, it steers the Run once, stops it if it is
          still over after the grace period, or asks you a Question.
        </p>
        <label>
          <input type="checkbox" checked={draft.supervisor.enabled} onChange={(e) => supervise({ enabled: e.target.checked })} />
          Supervisor on
        </label>
        {ACTED_CHECKS.map((check) => (
          <label key={check}>
            {CHECK_LABELS[check]} threshold
            <input
              type="number"
              step="0.05"
              value={draft.supervisor.thresholds[check]}
              onChange={(e) => supervise({ thresholds: { ...draft.supervisor.thresholds, [check]: e.target.value } })}
            />
          </label>
        ))}
        <label>
          Grace period after a steer (minutes)
          <input
            type="number"
            step="any"
            value={draft.supervisor.graceMinutes}
            onChange={(e) => supervise({ graceMinutes: e.target.value })}
          />
        </label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">Settings saved.</p>}
      <button type="submit" disabled={sending}>
        Save settings
      </button>
    </form>
  );
}

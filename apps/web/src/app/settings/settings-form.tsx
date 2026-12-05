"use client";

import type { ActedCheck, CodingHours, ModelRole, Settings, Weekday } from "@software-factory/foreman";
import { ACTED_CHECKS, MODEL_ROLES, WEEKDAYS } from "@software-factory/foreman/client";
import { Check, CircleAlert } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { sendCommand } from "../send-command";
import { SettingsSection } from "./settings-section";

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
  promoteAfter: string;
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
    promoteAfter: String(settings.promoteAfter),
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

const AMOUNTS = ["runBudgetUsd", "orderCapUsd", "monthlyCeilingUsd", "maxConcurrentRuns", "maxOpenOrdersPerRepo", "promoteAfter"] as const;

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

  if (!draft || !base) {
    return status === "Live" ? (
      <p className="m-0 text-sm text-muted-foreground">No Settings.</p>
    ) : (
      <div aria-hidden className="flex flex-col gap-5">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-40 rounded-xl" />
        ))}
      </div>
    );
  }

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

  const unsaved = Object.keys(edits(base, draft)).length > 0;

  return (
    <form onSubmit={submit} aria-label="Settings" className="flex flex-col gap-5">
      <SettingsSection
        id="limits"
        title="Limits and Cost"
        description="What a Run, an Order and the month may cost, and how much the factory does at once."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <NumberField label="Per-Run budget ($)" step="any" value={draft.runBudgetUsd} onChange={(value) => field("runBudgetUsd", value)} />
          <NumberField label="Default Order cap ($)" step="any" value={draft.orderCapUsd} onChange={(value) => field("orderCapUsd", value)} />
          <NumberField label="Monthly ceiling ($)" step="any" value={draft.monthlyCeilingUsd} onChange={(value) => field("monthlyCeilingUsd", value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <NumberField label="Run limit" step="1" value={draft.maxConcurrentRuns} onChange={(value) => field("maxConcurrentRuns", value)} />
          <NumberField
            label="Open Orders per Target Repo"
            step="1"
            value={draft.maxOpenOrdersPerRepo}
            onChange={(value) => field("maxOpenOrdersPerRepo", value)}
          />
        </div>
      </SettingsSection>

      <SettingsSection id="models" title="Models per Role" description="The Claude model each Role's Runs use.">
        <div className="grid gap-4 sm:grid-cols-2">
          {MODEL_ROLES.map((role) => (
            <Label key={role}>
              {MODEL_LABELS[role]}
              <Input className="font-mono text-xs" value={draft.models[role]} onChange={(e) => model(role, e.target.value)} autoComplete="off" />
            </Label>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection id="coding-hours" title="Coding Hours" description="No new Run starts during Coding Hours; Runs already working finish.">
        <div role="group" aria-label="Coding Hours days" className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((weekday) => (
            <label
              key={weekday}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-sm text-muted-foreground select-none hover:text-foreground has-checked:border-primary has-checked:bg-primary/15 has-checked:font-medium has-checked:text-foreground has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
            >
              <input
                type="checkbox"
                className="peer sr-only"
                checked={draft.codingHours.days.includes(weekday)}
                onChange={(e) => day(weekday, e.target.checked)}
              />
              <Check aria-hidden className="hidden size-3.5 peer-checked:block" />
              {DAY_LABELS[weekday]}
            </label>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Label>
            From
            <Input type="time" value={draft.codingHours.start} onChange={(e) => hours({ start: e.target.value })} />
          </Label>
          <Label>
            Until
            <Input type="time" value={draft.codingHours.end} onChange={(e) => hours({ end: e.target.value })} />
          </Label>
          <Label>
            Time zone
            <Input value={draft.codingHours.timeZone} onChange={(e) => hours({ timeZone: e.target.value })} autoComplete="off" />
          </Label>
        </div>
      </SettingsSection>

      <SettingsSection
        id="supervisor"
        title="Supervisor"
        description="Every few minutes the Supervisor scores each working Run. Over a threshold, it steers the Run once, stops it if it is still over after the grace period, or asks you a Question."
      >
        <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={draft.supervisor.enabled}
            onChange={(e) => supervise({ enabled: e.target.checked })}
          />
          Supervisor on
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          {ACTED_CHECKS.map((check) => (
            <NumberField
              key={check}
              label={`${CHECK_LABELS[check]} threshold`}
              step="0.05"
              value={draft.supervisor.thresholds[check]}
              onChange={(value) => supervise({ thresholds: { ...draft.supervisor.thresholds, [check]: value } })}
            />
          ))}
          <NumberField
            label="Grace period after a steer (minutes)"
            step="any"
            value={draft.supervisor.graceMinutes}
            onChange={(value) => supervise({ graceMinutes: value })}
          />
        </div>
      </SettingsSection>

      <SettingsSection
        id="lessons"
        title="Lessons"
        description="When the mistake a Brain lesson warns about keeps recurring, the Retro proposes a Diff check rule for the Target Repo's Run Recipe instead of another repeat."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField label="Recurrences that make a lesson a rule" step="1" value={draft.promoteAfter} onChange={(value) => field("promoteAfter", value)} />
        </div>
      </SettingsSection>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border-subtle bg-background py-3">
        <Button type="submit" disabled={sending}>
          Save settings
        </Button>
        {error ? (
          <p role="alert" className="m-0 flex items-center gap-1.5 text-sm text-failed">
            <CircleAlert aria-hidden className="size-4 shrink-0" />
            {error}
          </p>
        ) : saved ? (
          <p role="status" className="m-0 flex items-center gap-1.5 text-sm text-done">
            <Check aria-hidden className="size-4 shrink-0" />
            Settings saved.
          </p>
        ) : (
          unsaved && <p className="m-0 text-sm text-muted-foreground">Unsaved changes. Saving sends only what you changed.</p>
        )}
      </div>
    </form>
  );
}

function NumberField({ label, step, value, onChange }: { label: string; step: string; value: string; onChange: (value: string) => void }) {
  return (
    <Label>
      {label}
      <Input type="number" step={step} value={value} onChange={(e) => onChange(e.target.value)} className="tabular-nums" />
    </Label>
  );
}

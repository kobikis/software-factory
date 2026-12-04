"use client";

import type { ModelRole, Settings } from "@software-factory/foreman";
import { MODEL_ROLES } from "@software-factory/foreman/client";
import { useEffect, useState, type FormEvent } from "react";
import { sendCommand } from "../send-command";
import { useForemanOrders } from "../use-foreman-orders";

const MODEL_LABELS: Record<ModelRole, string> = {
  pm: "PM model",
  implementer: "Implementer model",
  reviewer: "Reviewer model",
  verifier: "Verifier model",
};

/** What the form holds: every field as typed, so the Foreman, not the form, judges what is valid. */
interface Draft {
  runBudgetUsd: string;
  orderCapUsd: string;
  monthlyCeilingUsd: string;
  maxConcurrentRuns: string;
  maxOpenOrdersPerRepo: string;
  models: Record<ModelRole, string>;
}

function draftOf(settings: Settings): Draft {
  return {
    runBudgetUsd: String(settings.runBudgetUsd),
    orderCapUsd: String(settings.orderCapUsd),
    monthlyCeilingUsd: String(settings.monthlyCeilingUsd),
    maxConcurrentRuns: String(settings.maxConcurrentRuns),
    maxOpenOrdersPerRepo: String(settings.maxOpenOrdersPerRepo),
    models: { ...settings.models },
  };
}

/** Edits the caps, the Run limit, the open-Order limit per Target Repo and the model per Role, starting from the Foreman's current Settings. */
export function SettingsForm() {
  const { settings, status } = useForemanOrders();
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);

  // The first Settings to arrive fill the form; later changes don't overwrite the owner's typing.
  useEffect(() => {
    if (settings && !draft) setDraft(draftOf(settings));
  }, [settings, draft]);

  if (!draft) return <p className="status">{status === "Live" ? "No Settings." : "Loading…"}</p>;

  function field(name: Exclude<keyof Draft, "models">, value: string) {
    setDraft((current) => current && { ...current, [name]: value });
    setSaved(false);
  }

  function model(role: ModelRole, value: string) {
    setDraft((current) => current && { ...current, models: { ...current.models, [role]: value } });
    setSaved(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setSending(true);
    setError(null);
    setSaved(false);
    const result = await sendCommand({
      type: "UpdateSettings",
      settings: {
        runBudgetUsd: Number(draft.runBudgetUsd),
        orderCapUsd: Number(draft.orderCapUsd),
        monthlyCeilingUsd: Number(draft.monthlyCeilingUsd),
        maxConcurrentRuns: Number(draft.maxConcurrentRuns),
        maxOpenOrdersPerRepo: Number(draft.maxOpenOrdersPerRepo),
        models: draft.models,
      },
      from: "ui",
    });
    if (result.ok) setSaved(true);
    else setError(result.error);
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
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">Settings saved.</p>}
      <button type="submit" disabled={sending}>
        Save settings
      </button>
    </form>
  );
}

"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { TargetRepoChoice } from "@software-factory/foreman";
import { sendCommand } from "./send-command";

/** How long the form waits after the owner stops typing before it asks what the Target Repo resolves to. */
const PREVIEW_DELAY_MS = 300;

/**
 * What the typed Target Repo resolves to, asked of the Foreman once the owner
 * pauses typing: undefined while there is nothing to show.
 */
function useTargetRepoPreview(input: string): TargetRepoChoice | undefined {
  const [preview, setPreview] = useState<{ input: string; choice: TargetRepoChoice } | undefined>(undefined);
  useEffect(() => {
    const typed = input.trim();
    if (typed === "") return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/target-repo?${new URLSearchParams({ input: typed })}`);
        const choice = (await response.json()) as TargetRepoChoice;
        if (current) setPreview({ input: typed, choice });
      } catch {
        // No preview: starting the Order still says what's wrong.
      }
    }, PREVIEW_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [input]);
  return preview !== undefined && preview.input === input.trim() ? preview.choice : undefined;
}

/**
 * Sends a StartOrder command and shows the Foreman's answer. The new Order
 * reaches the board through the event stream, not from here.
 */
export function StartOrderForm() {
  const [request, setRequest] = useState("");
  const [targetRepo, setTargetRepo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const preview = useTargetRepoPreview(targetRepo);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "StartOrder", request, targetRepo });
    if (result.ok) {
      setRequest("");
      setTargetRepo("");
    } else {
      setError(result.error);
    }
    setSending(false);
  }

  return (
    <form onSubmit={submit} aria-labelledby="start-order-heading">
      <h2 id="start-order-heading">Start an Order</h2>
      <label>
        Request
        <textarea value={request} onChange={(e) => setRequest(e.target.value)} rows={3} />
      </label>
      <label>
        Target Repo
        <input
          value={targetRepo}
          onChange={(e) => setTargetRepo(e.target.value)}
          placeholder="owner/name or ~/path/to/repo"
          autoComplete="off"
          aria-describedby="target-repo-preview"
        />
      </label>
      <p id="target-repo-preview" data-testid="target-repo-preview" aria-live="polite">
        {preview === undefined ? "" : preview.ok ? `→ ${preview.targetRepo}` : preview.error}
      </p>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={sending}>
        Start Order
      </button>
    </form>
  );
}

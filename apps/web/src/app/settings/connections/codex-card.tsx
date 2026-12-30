"use client";

import type { ConnectionView, SecondVendorSettings, TokenPrices } from "@software-factory/foreman";
import { allowsSecondVendor, OPENAI_KEYS_URL, OPENAI_PRICING_URL } from "@software-factory/foreman/client";
import { ExternalLink } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useForemanOrders } from "@/hooks/use-foreman";
import { showToast } from "@/lib/show-toast";
import { sendCommand } from "../../send-command";
import { Hint, Step } from "./card-parts";
import { ConnectionCard } from "./connection-card";
import { connectionRequest } from "./request";

/** What the server's Codex routes answer, besides `ok`, `message` and `error` (apps/web/src/server/api-key-connection.ts). */
interface CodexFields {
  /** On a check: whether OpenAI took the key. */
  readonly works: boolean;
  /** On a refusal: why the pasted key isn't kept. */
  readonly keyProblem: string;
}

/**
 * The Codex card (ADR-0024): the OpenAI API key a Second-vendor Reviewer
 * runs on, its model with what that costs, and the Target Repos whose code
 * the owner lets OpenAI read. All three are the owner's; it reviews nothing
 * until each is there.
 */
export function CodexCard({ connection }: { connection: ConnectionView }) {
  const { state } = connection;
  const saved = state === "connected" || state === "needs-attention";
  return (
    <ConnectionCard connection={connection} controls={saved ? <SavedKeyControls /> : undefined}>
      {(state === "not-connected" || state === "needs-attention") && <ConnectCodex again={state === "needs-attention"} />}
      <ReviewerSettings />
    </ConnectionCard>
  );
}

/** Where to make a key, and the field to paste it in: the server checks it with OpenAI before it keeps it. */
function ConnectCodex({ again }: { again: boolean }) {
  const id = useId();
  const [apiKey, setApiKey] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem(undefined);
    const answer = await connectionRequest<CodexFields>("POST", "/api/connections/codex", { apiKey });
    setBusy(false);
    if (!answer.ok) return setProblem(answer.keyProblem ?? answer.error ?? "Codex didn't connect.");
    setApiKey("");
    showToast({ kind: "success", title: "Codex connected", description: answer.message ?? "" });
  }

  return (
    <section aria-label={again ? "Connect Codex again" : "Connect Codex"} className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      {again && <Hint>Paste a new API key to replace the saved one.</Hint>}
      <ol className="m-0 flex list-none flex-col gap-5 p-0">
        <Step number={1} title="Make an API key on OpenAI's platform">
          <Hint>
            Make one for the factory alone. Usage is billed to your OpenAI account; the factory counts it from the prices you give below, toward the same Run, Order and monthly limits. A ChatGPT
            plan isn&apos;t taken here.
          </Hint>
          <div>
            <Button asChild variant="outline" size="sm">
              <a href={OPENAI_KEYS_URL} target="_blank" rel="noreferrer">
                Open API keys on OpenAI&apos;s platform
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </Button>
          </div>
        </Step>
        <Step number={2} title="Paste it">
          <form onSubmit={connect} aria-label="Codex's API key" className="flex max-w-[480px] flex-col gap-3">
            <Label>
              OpenAI API key
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="sk-…"
                value={apiKey}
                className="font-mono"
                aria-invalid={problem !== undefined}
                aria-describedby={problem !== undefined ? `${id}-problem` : undefined}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setProblem(undefined);
                }}
              />
              {problem !== undefined && (
                <span id={`${id}-problem`} role="alert" className="text-xs font-normal leading-relaxed text-failed">
                  {problem}
                </span>
              )}
            </Label>
            <div>
              <Button type="submit" size="sm" disabled={busy || apiKey === ""}>
                {busy ? "Checking…" : "Check and connect"}
              </Button>
            </div>
            <Hint>The factory checks the key with OpenAI, which costs nothing, before it saves it in the Keychain. Only the sandbox gateway gets it, and it never shows again.</Hint>
          </form>
        </Step>
      </ol>
    </section>
  );
}

/** Once a key is saved: check it again with OpenAI, or disconnect after the owner confirms. */
function SavedKeyControls() {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ readonly works: boolean; readonly message: string } | undefined>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function check() {
    setBusy(true);
    const answer = await connectionRequest<CodexFields>("POST", "/api/connections/codex/check");
    setBusy(false);
    setChecked(answer.ok ? { works: answer.works === true, message: answer.message ?? "" } : { works: false, message: answer.keyProblem ?? answer.error ?? "" });
  }

  async function disconnect() {
    setBusy(true);
    setError(undefined);
    const answer = await connectionRequest("DELETE", "/api/connections/codex");
    setBusy(false);
    if (!answer.ok) return setError(answer.error ?? "Codex didn't disconnect.");
    setOpen(false);
    showToast({ kind: "success", title: "Codex disconnected", description: answer.message ?? "" });
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={check}>
        {busy && !open ? "Checking…" : "Check key"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setError(undefined);
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            Disconnect
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Disconnect Codex?</DialogTitle>
          <DialogDescription>
            The factory deletes its OpenAI API key. High-risk Tickets in the repos you allowed go on without the second vendor, and say so. The key itself stays on OpenAI&apos;s platform until you
            delete it there.
          </DialogDescription>
          {error !== undefined && (
            <p role="alert" className="m-0 text-sm text-failed">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" disabled={busy} onClick={disconnect}>
              Disconnect Codex
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {checked !== undefined && (
        <p role="status" className={checked.works ? "m-0 basis-full text-xs leading-relaxed" : "m-0 basis-full text-xs leading-relaxed text-failed"}>
          {checked.message}
        </p>
      )}
    </>
  );
}

const PRICE_LABELS: Readonly<Record<keyof TokenPrices, string>> = {
  input: "Input",
  cachedInput: "Cached input",
  cacheWrite: "Cache write",
  output: "Output",
};
const PRICES = Object.keys(PRICE_LABELS) as (keyof TokenPrices)[];

/** What the form holds: every field as typed, so the Foreman judges what is valid. */
interface Draft {
  readonly model: string;
  readonly prices: Readonly<Record<keyof TokenPrices, string>>;
}

function draftOf({ model, prices }: SecondVendorSettings): Draft {
  // A price never given shows as an empty field, not as 0.
  const given = prices.input > 0 || prices.output > 0;
  return { model, prices: Object.fromEntries(PRICES.map((name) => [name, given ? String(prices[name]) : ""])) as Draft["prices"] };
}

/** The Second-vendor Reviewer's Settings: its model and that model's prices, saved together, and the allowed Target Repos. */
function ReviewerSettings() {
  const { settings, orders } = useForemanOrders();
  if (settings === undefined || settings === null) return null;
  const { repos } = settings.secondVendor;
  // As the owner allowed them, then the factory's other repos: one row each, whatever their case.
  const known = [...repos, ...new Set(orders.flatMap((order) => order.targetRepos).filter((repo) => !allowsSecondVendor(settings.secondVendor, repo)))].sort();
  return (
    <section aria-label="The Second-vendor Reviewer" className="flex flex-col gap-5 border-t border-border-subtle pt-4">
      <ModelForm current={settings.secondVendor} />
      <AllowedRepos allowed={repos} known={known} />
    </section>
  );
}

function ModelForm({ current }: { current: SecondVendorSettings }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(current));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);
  const { model } = current;

  // A model saved from another screen fills the form; the owner's own save leaves what they typed.
  useEffect(() => setDraft((typed) => (typed.model.trim() === model ? typed : draftOf(current))), [model]); // eslint-disable-line react-hooks/exhaustive-deps

  function change(next: Partial<Draft>) {
    setDraft((typed) => ({ ...typed, ...next }));
    setSaved(false);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    // An empty field is no number: the Foreman says which price is missing.
    const prices = Object.fromEntries(PRICES.map((name) => [name, draft.prices[name].trim() === "" ? null : Number(draft.prices[name])]));
    const result = await sendCommand({ type: "UpdateSettings", settings: { secondVendor: { model: draft.model, prices: prices as unknown as TokenPrices } }, from: "ui" });
    setSending(false);
    if (result.ok) setSaved(true);
    else setError(result.error);
  }

  return (
    <form onSubmit={save} aria-label="Codex's model" className="flex flex-col gap-3">
      <h3 className="m-0 text-xs font-semibold">Model and prices</h3>
      <Hint>
        Codex reports tokens, not dollars, so the factory works out each review&apos;s Cost from these prices: dollars for a million tokens, at the standard tier&apos;s short-context rates, from{" "}
        <a href={OPENAI_PRICING_URL} target="_blank" rel="noreferrer" className="font-medium text-link underline">
          OpenAI&apos;s price list
        </a>
        . Put 0 for a price the model doesn&apos;t have.
      </Hint>
      <Label className="max-w-[320px]">
        Model
        <Input className="font-mono text-xs" value={draft.model} onChange={(event) => change({ model: event.target.value })} autoComplete="off" spellCheck={false} required />
      </Label>
      <div className="grid gap-3 sm:grid-cols-4">
        {PRICES.map((name) => (
          <Label key={name}>
            {PRICE_LABELS[name]} ($)
            <Input
              type="number"
              step="any"
              min="0"
              className="tabular-nums"
              value={draft.prices[name]}
              onChange={(event) => change({ prices: { ...draft.prices, [name]: event.target.value } })}
            />
          </Label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" size="sm" disabled={sending}>
          Save model
        </Button>
        {saved && (
          <p role="status" className="m-0 text-xs text-done">
            Model saved.
          </p>
        )}
      </div>
      {error !== undefined && (
        <p role="alert" className="m-0 text-xs text-failed">
          {error}
        </p>
      )}
    </form>
  );
}

/** The Target Repos the owner lets OpenAI read: the factory's known repos, and any other typed in. */
function AllowedRepos({ allowed, known }: { allowed: readonly string[]; known: readonly string[] }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function save(repos: readonly string[]): Promise<boolean> {
    setSending(true);
    setError(undefined);
    const result = await sendCommand({ type: "UpdateSettings", settings: { secondVendor: { repos } }, from: "ui" });
    setSending(false);
    if (!result.ok) setError(result.error);
    return result.ok;
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (typed.trim() !== "" && (await save([...allowed, typed.trim()]))) setTyped("");
  }

  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={sending} aria-labelledby={`${id}-legend`} className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend id={`${id}-legend`} className="mb-2 text-xs font-semibold">
          Target Repos OpenAI may read
        </legend>
        <Hint>
          Allowing a repo sends OpenAI its code and the text of its high-risk Tickets (for a fix in a one-repo Order, the spec too) whenever one is reviewed. That can&apos;t be undone. Nothing from your Brain,
          your MCP connections or other repos is sent.
        </Hint>
        {known.length === 0 ? (
          <Hint>No Target Repos yet: add one below.</Hint>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {known.map((repo) => (
              <li key={repo}>
                <label className="flex min-h-6 w-fit items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={allowed.includes(repo)}
                    onChange={(event) => void save(event.target.checked ? [...allowed, repo] : allowed.filter((each) => each !== repo))}
                  />
                  <code>{repo}</code>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <form aria-label="Allow another Target Repo" onSubmit={add} className="flex max-w-[480px] flex-wrap items-end gap-2">
        <Label className="min-w-0 flex-1">
          Another Target Repo
          <Input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="owner/name" autoComplete="off" spellCheck={false} />
        </Label>
        <Button type="submit" variant="outline" size="sm" disabled={sending}>
          Allow repo
        </Button>
      </form>
      {error !== undefined && (
        <p role="alert" className="m-0 text-xs text-failed">
          {error}
        </p>
      )}
    </div>
  );
}

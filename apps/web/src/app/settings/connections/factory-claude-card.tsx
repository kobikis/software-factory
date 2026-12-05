"use client";

import type { ConnectionView } from "@software-factory/foreman";
import { ANTHROPIC_LEGAL_URL, CLAUDE_CONSOLE_KEYS_URL, factoryClaudeNotice } from "@software-factory/foreman/client";
import { ExternalLink } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showToast } from "@/lib/show-toast";
import { Hint, Step } from "./card-parts";
import { ConnectionCard } from "./connection-card";
import { connectionRequest, type ConnectionReply } from "./request";

/** What the server's Claude for the factory routes answer, besides `ok` and `error` (apps/web/src/server/factory-claude.ts). */
interface FactoryClaudeFields {
  /** On a check: whether Claude took the key. */
  readonly works: boolean;
  /** On a refusal: why the pasted key isn't kept. */
  readonly keyProblem: string;
}

type FactoryClaudeAnswer = ConnectionReply<FactoryClaudeFields>;

/**
 * The Claude for the factory card: walks the owner through making an
 * Anthropic API key in the Claude Console, checks a pasted key with Claude,
 * connects (checking it again) and disconnects. New Runs and the Supervisor
 * use the key from then on, without a restart. Read-only while the env file
 * sets the factory's Claude credential; on a subscription token from there
 * it says so and offers nothing to change.
 */
export function FactoryClaudeCard({ connection }: { connection: ConnectionView }) {
  const state = connection.state;
  const notice = factoryClaudeNotice(connection);
  const saved = connection.name === "factory-claude" && connection.details?.credential === "api-key" && state !== "from-env";
  return (
    <ConnectionCard connection={connection} controls={saved ? <FactoryClaudeSavedControls /> : undefined}>
      {notice !== undefined && <Hint>{notice}</Hint>}
      {state === "not-connected" && <ConnectFactoryClaude />}
      {state === "needs-attention" && <ConnectFactoryClaude again />}
    </ConnectionCard>
  );
}

/** The steps to connect: make an API key in the Claude Console, paste and check it, connect. */
function ConnectFactoryClaude({ again = false }: { again?: boolean }) {
  const id = useId();
  const [apiKey, setApiKey] = useState("");
  const [checked, setChecked] = useState<{ works: boolean; message: string } | undefined>();
  const [problems, setProblems] = useState<Extract<FactoryClaudeAnswer, { ok: false }> | undefined>();
  const [busy, setBusy] = useState<"checking" | "connecting" | undefined>();

  function changeKey(value: string) {
    setApiKey(value);
    setChecked(undefined);
    setProblems(undefined);
  }

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("checking");
    setProblems(undefined);
    const answer = await connectionRequest<FactoryClaudeFields>("POST", "/api/connections/factory-claude/check", { apiKey });
    setBusy(undefined);
    if (!answer.ok) {
      setChecked(undefined);
      setProblems(answer);
      return;
    }
    setChecked({ works: answer.works === true, message: answer.message ?? "" });
  }

  async function connect() {
    setBusy("connecting");
    setProblems(undefined);
    const answer = await connectionRequest<FactoryClaudeFields>("POST", "/api/connections/factory-claude", { apiKey });
    setBusy(undefined);
    if (!answer.ok) {
      setChecked(undefined);
      setProblems(answer);
      return;
    }
    setApiKey("");
    setChecked(undefined);
    showToast({ kind: "success", title: "Claude connected", description: answer.message ?? "New Runs and the Supervisor use this key." });
  }

  const keyProblem = problems?.keyProblem;
  return (
    <section aria-label={again ? "Connect Claude for the factory again" : "Connect Claude for the factory"} className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      {again && <Hint>Paste a new API key to replace the saved one.</Hint>}
      <ol className="m-0 flex list-none flex-col gap-5 p-0">
        <Step number={1} title="Make an API key in the Claude Console">
          <Hint>
            The coding agents (implementer, reviewer, verifier) and the Supervisor run on Claude with this key. Make one key for the factory alone in
            the Claude Console, under API keys.
          </Hint>
          <Hint>
            What it costs: usage is billed to your Claude Console account at Anthropic&apos;s API prices. Each Run spends up to its budget, and the
            Supervisor&apos;s checks on Haiku cost a fraction of a cent each. Checking a key sends Claude one tiny request, also a fraction of a cent.
          </Hint>
          <div>
            <Button asChild variant="outline" size="sm">
              <a href={CLAUDE_CONSOLE_KEYS_URL} target="_blank" rel="noreferrer">
                Open API keys in the Claude Console
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </Button>
          </div>
          <Hint>
            A Claude subscription token isn&apos;t taken here: a subscription is for personal use only, under Anthropic&apos;s terms (
            <a href={ANTHROPIC_LEGAL_URL} target="_blank" rel="noreferrer" className="font-medium text-link underline">
              Anthropic&apos;s legal and compliance page
            </a>
            ).
          </Hint>
        </Step>

        <Step number={2} title="Paste it">
          <form onSubmit={check} aria-label="The factory's API key" className="flex max-w-[480px] flex-col gap-3">
            <Label>
              Anthropic API key
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="sk-ant-…"
                value={apiKey}
                className="font-mono"
                aria-invalid={keyProblem !== undefined}
                aria-describedby={keyProblem !== undefined ? `${id}-key` : `${id}-key-hint`}
                onChange={(event) => changeKey(event.target.value)}
              />
              {keyProblem !== undefined ? (
                <span id={`${id}-key`} role="alert" className="text-xs font-normal leading-relaxed text-failed">
                  {keyProblem}
                </span>
              ) : (
                <span id={`${id}-key-hint`} className="font-normal">
                  It starts with sk-ant-
                </span>
              )}
            </Label>
            <div>
              <Button type="submit" variant="outline" size="sm" disabled={busy !== undefined || apiKey === ""}>
                {busy === "checking" ? "Checking…" : "Check key"}
              </Button>
            </div>
            <Hint>
              The factory checks the key with Claude before it saves anything. A saved key goes into the Keychain; only the sandbox gateway and the
              Supervisor get it, and it never shows again.
            </Hint>
          </form>
        </Step>

        {checked !== undefined && (
          <Step number={3} title="Connect">
            <p role="status" className={checked.works ? "m-0 text-xs leading-relaxed" : "m-0 text-xs leading-relaxed text-failed"}>
              {checked.message}
            </p>
            {checked.works && (
              <div>
                <Button type="button" size="sm" disabled={busy !== undefined} onClick={connect}>
                  {busy === "connecting" ? "Connecting…" : "Connect"}
                </Button>
              </div>
            )}
          </Step>
        )}
      </ol>
      {problems?.error !== undefined && (
        <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
          {problems.error}
        </p>
      )}
    </section>
  );
}

/** Once a key is saved: check it again with Claude, or disconnect after the owner confirms. */
function FactoryClaudeSavedControls() {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ works: boolean; message: string } | undefined>();
  const [error, setError] = useState<string | undefined>();

  async function check() {
    setBusy(true);
    setError(undefined);
    const answer = await connectionRequest<FactoryClaudeFields>("POST", "/api/connections/factory-claude/check", {});
    setBusy(false);
    if (!answer.ok) {
      setChecked(undefined);
      setError(answer.keyProblem ?? answer.error);
      return;
    }
    setChecked({ works: answer.works === true, message: answer.message ?? "" });
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={check}>
        {busy ? "Checking…" : "Check key"}
      </Button>
      <DisconnectFactoryClaude />
      {checked !== undefined && (
        <p role="status" className={checked.works ? "m-0 basis-full text-xs leading-relaxed" : "m-0 basis-full text-xs leading-relaxed text-failed"}>
          {checked.message}
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="m-0 basis-full text-xs leading-relaxed text-failed">
          {error}
        </p>
      )}
    </>
  );
}

/** Disconnect, after the owner confirms: deletes the key; new real Runs are refused until there is one again. */
function DisconnectFactoryClaude() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);

  async function disconnect() {
    setSending(true);
    setError(undefined);
    const answer = await connectionRequest<FactoryClaudeFields>("DELETE", "/api/connections/factory-claude");
    setSending(false);
    if (!answer.ok) {
      setError(answer.error ?? "Claude for the factory didn't disconnect.");
      return;
    }
    setOpen(false);
    showToast({ kind: "success", title: "Claude disconnected", description: answer.message ?? "The factory's API key is deleted." });
  }

  return (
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
        <DialogTitle>Disconnect Claude for the factory?</DialogTitle>
        <DialogDescription>
          The factory deletes its API key. Runs already working keep the credential they started with; new real Runs, and the Supervisor&apos;s
          checks of them, are refused until there&apos;s a key again. The key itself stays in the Claude Console until you delete it there.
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
          <Button type="button" variant="destructive" disabled={sending} onClick={disconnect}>
            Disconnect Claude
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

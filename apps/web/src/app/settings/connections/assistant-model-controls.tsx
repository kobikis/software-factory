"use client";

import type { AssistantRuntime, ConnectionView } from "@software-factory/foreman";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { showToast } from "@/lib/show-toast";
import { cn } from "@/lib/utils";

type AssistantModelView = Extract<ConnectionView, { name: "assistant-model" }>;

const RUNTIMES: readonly { readonly value: AssistantRuntime; readonly label: string; readonly hint: string }[] = [
  { value: "canned", label: "Canned", hint: "Made-up answers, no cost" },
  { value: "agent-sdk", label: "Claude", hint: "The Agent SDK, with its own token" },
];

const ENDPOINT = "/api/connections/assistant-model";

/** What leads a check's result: whether Claude took the token, or nothing when there was nothing to ask it. */
const CHECK_OUTCOME_WORDS = { works: "Token works. ", refused: "Token refused. ", error: "" } as const;

/** What the server said, in words: `{ok, message}` or `{ok: false, error}`. */
type Reply = { ok: true; message: string; works?: boolean } | { ok: false; error: string };

async function send(method: "PUT" | "POST" | "DELETE", path: string, body?: unknown): Promise<Reply> {
  try {
    const response = await fetch(path, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return (await response.json()) as Reply;
  } catch {
    return { ok: false, error: "The factory didn't answer. Is it still running?" };
  }
}

/**
 * The Assistant's model card's controls: the runtime switch, its own Claude
 * token (sent to the server once, never shown again), Check, which asks
 * Claude only when pressed, and Remove token. Saving restarts the Assistant.
 */
export function AssistantModelControls({ connection }: { connection: AssistantModelView }) {
  const current = connection.details.runtime ?? "canned";
  const [runtime, setRuntime] = useState<AssistantRuntime>(current);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"save" | "check" | "remove" | undefined>();
  const [checkResult, setCheckResult] = useState<{ outcome: keyof typeof CHECK_OUTCOME_WORDS; message: string } | undefined>();
  const tokenSet = connection.details.credentials === "claude-token";
  const id = useId();

  // Follows the server once it reports a change, e.g. after a save.
  useEffect(() => setRuntime(current), [current]);

  async function save() {
    setBusy("save");
    const reply = await send("PUT", ENDPOINT, { runtime, ...(token.trim() !== "" && { token }) });
    setBusy(undefined);
    if (reply.ok) {
      setToken("");
      showToast({ kind: "success", title: reply.message });
    } else {
      showToast({ kind: "error", title: "Couldn't save the Assistant's model", description: reply.error });
    }
  }

  async function check() {
    setBusy("check");
    setCheckResult(undefined);
    const reply = await send("POST", `${ENDPOINT}/check`, token.trim() === "" ? {} : { token });
    setBusy(undefined);
    setCheckResult(reply.ok ? { outcome: reply.works ? "works" : "refused", message: reply.message } : { outcome: "error", message: reply.error });
  }

  async function remove() {
    setBusy("remove");
    const reply = await send("DELETE", ENDPOINT);
    setBusy(undefined);
    setCheckResult(undefined);
    if (reply.ok) showToast({ kind: "success", title: reply.message });
    else showToast({ kind: "error", title: "Couldn't remove the token", description: reply.error });
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-runtime`} className="text-xs font-medium text-muted-foreground">
          Runtime
        </span>
        <div role="radiogroup" aria-labelledby={`${id}-runtime`} className="flex w-fit flex-wrap rounded-lg border border-border bg-popover p-[3px]">
          {RUNTIMES.map((choice) => (
            <button
              key={choice.value}
              type="button"
              role="radio"
              aria-checked={runtime === choice.value}
              aria-describedby={`${id}-${choice.value}`}
              onClick={() => setRuntime(choice.value)}
              className={cn(
                "flex h-auto flex-col items-start rounded-md bg-transparent px-3 py-1.5 text-left text-sm text-muted-foreground hover:text-foreground",
                runtime === choice.value && "bg-accent font-medium text-foreground",
              )}
            >
              {choice.label}
              <span id={`${id}-${choice.value}`} className="text-2xs font-normal text-muted-foreground">
                {choice.hint}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex max-w-[480px] flex-col gap-1.5">
        <label htmlFor={`${id}-token`} className="text-xs font-medium text-muted-foreground">
          Claude token
        </label>
        <Input
          id={`${id}-token`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(event) => setToken(event.target.value)}
          placeholder={tokenSet ? "Saved. Paste a new one to replace it" : "sk-ant-oat01-…"}
          aria-describedby={`${id}-token-help`}
          className="font-mono"
        />
        <p id={`${id}-token-help`} className="m-0 text-xs leading-relaxed text-muted-foreground">
          The Assistant&apos;s own token: run <code className="font-mono">claude setup-token</code> and paste what it prints. It goes into the
          Keychain, only the Assistant&apos;s process gets it, and it is never shown again.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <Button type="button" size="sm" onClick={save} disabled={busy !== undefined}>
          {busy === "save" ? "Saving…" : "Save and restart the Assistant"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={check} disabled={busy !== undefined} aria-describedby={`${id}-check-cost`}>
          {busy === "check" ? "Checking…" : "Check token"}
        </Button>
        {tokenSet && (
          <Button type="button" size="sm" variant="outline" onClick={remove} disabled={busy !== undefined}>
            {busy === "remove" ? "Removing…" : "Remove token"}
          </Button>
        )}
      </div>
      <p id={`${id}-check-cost`} className="m-0 text-xs leading-relaxed text-muted-foreground">
        Check sends Claude one tiny request with the token, which costs a fraction of a cent. It checks the token you pasted, or the saved one.
        Saving never checks by itself.
      </p>
      <p role="status" aria-label="Token check" className={cn("m-0 text-xs", checkResult === undefined && "sr-only")}>
        {checkResult !== undefined && (
          <span className={checkResult.outcome === "works" ? "text-done" : "text-failed"}>
            {CHECK_OUTCOME_WORDS[checkResult.outcome]}
            {checkResult.message}
          </span>
        )}
      </p>
    </div>
  );
}

"use client";

import type { AssistantRuntime, ConnectionView } from "@software-factory/foreman";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { showToast } from "@/lib/show-toast";
import { cn } from "@/lib/utils";
import { Hint } from "./card-parts";
import { connectionRequest } from "./request";

type AssistantModelView = Extract<ConnectionView, { name: "assistant-model" }>;

const RUNTIMES: readonly { readonly value: AssistantRuntime; readonly label: string; readonly hint: string }[] = [
  { value: "canned", label: "Canned", hint: "Made-up answers, no cost" },
  { value: "agent-sdk", label: "Claude", hint: "The Agent SDK, with its own token" },
];

const ENDPOINT = "/api/connections/assistant-model";

/** What leads a check's result: whether Claude took the token, or nothing when there was nothing to ask it. */
const CHECK_OUTCOME_WORDS = { works: "Token works. ", refused: "Token refused. ", error: "" } as const;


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
    const reply = await connectionRequest("PUT", ENDPOINT, { runtime, ...(token.trim() !== "" && { token }) });
    setBusy(undefined);
    if (reply.ok) {
      setToken("");
      showToast({ kind: "success", title: reply.message ?? "Saved." });
    } else {
      showToast({ kind: "error", title: "Couldn't save the Assistant's model", description: reply.error });
    }
  }

  async function check() {
    setBusy("check");
    setCheckResult(undefined);
    const reply = await connectionRequest<{ works: boolean }>("POST", `${ENDPOINT}/check`, token.trim() === "" ? {} : { token });
    setBusy(undefined);
    setCheckResult(reply.ok ? { outcome: reply.works ? "works" : "refused", message: reply.message ?? "" } : { outcome: "error", message: reply.error });
  }

  async function remove() {
    setBusy("remove");
    const reply = await connectionRequest("DELETE", ENDPOINT);
    setBusy(undefined);
    setCheckResult(undefined);
    if (reply.ok) showToast({ kind: "success", title: reply.message ?? "Removed the Assistant's token." });
    else showToast({ kind: "error", title: "Couldn't remove the token", description: reply.error });
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label id={`${id}-runtime`}>Runtime</Label>
        <SegmentedControl labelledBy={`${id}-runtime`} choices={RUNTIMES} value={runtime} onChange={setRuntime} />
      </div>

      <div className="flex max-w-[480px] flex-col gap-1.5">
        <Label htmlFor={`${id}-token`}>Claude token</Label>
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
        <Hint id={`${id}-token-help`}>
          The Assistant&apos;s own token: run <code className="font-mono">claude setup-token</code> and paste what it prints. It goes into the
          Keychain, only the Assistant&apos;s process gets it, and it is never shown again.
        </Hint>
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
      <Hint id={`${id}-check-cost`}>
        Check sends Claude one tiny request with the token, which costs a fraction of a cent. It checks the token you pasted, or the saved one.
        Saving never checks by itself.
      </Hint>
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

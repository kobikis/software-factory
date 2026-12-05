"use client";

import type { AssistantModelId, AssistantRuntime, AssistantSettingVariable, ConnectionView } from "@software-factory/foreman";
import { ASSISTANT_MODELS, DEFAULT_ASSISTANT_MODEL, parseTaskBudget, TASK_BUDGET_USD } from "@software-factory/foreman/client";
import { FileLock2 } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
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

const MODELS = ASSISTANT_MODELS.map(({ id, label, note }) => ({ value: id as AssistantModelId, label, hint: note }));

const ENDPOINT = "/api/connections/assistant-model";

/** What leads a check's result: whether Claude took the token, or nothing when there was nothing to ask it. */
const CHECK_OUTCOME_WORDS = { works: "Token works. ", refused: "Token refused. ", error: "" } as const;

/**
 * The Assistant's model card's controls: the runtime switch; with Claude,
 * its model and Task budget; its own Claude token (sent to the server once,
 * never shown again); Check, which asks Claude only when pressed; and Remove
 * token. Saving restarts the Assistant if anything changed. A model or budget
 * the env file sets is read-only and names its variable.
 */
export function AssistantModelControls({ connection }: { connection: AssistantModelView }) {
  const current = connection.details.runtime ?? "canned";
  const currentModel = connection.details.model ?? DEFAULT_ASSISTANT_MODEL;
  const currentBudget = String(connection.details.taskBudgetUsd ?? TASK_BUDGET_USD.default);
  const fromEnv = new Set<AssistantSettingVariable>(connection.details.settingsFromEnv ?? []);
  const modelLocked = fromEnv.has("ASSISTANT_MODEL");
  const budgetLocked = fromEnv.has("ASSISTANT_TASK_BUDGET_USD");
  const [runtime, setRuntime] = useState<AssistantRuntime>(current);
  const [model, setModel] = useState<AssistantModelId>(currentModel);
  const [budget, setBudget] = useState(currentBudget);
  const [budgetProblem, setBudgetProblem] = useState<string | undefined>();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"save" | "check" | "remove" | undefined>();
  const [checkResult, setCheckResult] = useState<{ outcome: keyof typeof CHECK_OUTCOME_WORDS; message: string } | undefined>();
  const tokenSet = connection.details.credentials === "claude-token";
  const id = useId();

  // Follows the server once it reports a change, e.g. after a save.
  useEffect(() => setRuntime(current), [current]);
  useEffect(() => setModel(currentModel), [currentModel]);
  useEffect(() => {
    setBudget(currentBudget);
    setBudgetProblem(undefined);
  }, [currentBudget]);

  async function save() {
    // The model and budget go with Claude only, and never one the env file sets.
    const claude = runtime === "agent-sdk";
    let taskBudgetUsd: number | undefined;
    if (claude && !budgetLocked) {
      const parsed = parseTaskBudget(budget);
      if (!parsed.ok) {
        setBudgetProblem(parsed.error);
        return;
      }
      taskBudgetUsd = parsed.usd;
    }
    setBudgetProblem(undefined);
    setBusy("save");
    const reply = await connectionRequest("PUT", ENDPOINT, {
      runtime,
      ...(token.trim() !== "" && { token }),
      ...(claude && !modelLocked && { model }),
      ...(taskBudgetUsd !== undefined && { taskBudgetUsd }),
    });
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

      {runtime === "agent-sdk" && (
        <>
          <LockableField locked={modelLocked} variable="ASSISTANT_MODEL" noteId={`${id}-model-env`}>
            <Label id={`${id}-model`}>Model</Label>
            <SegmentedControl labelledBy={`${id}-model`} choices={MODELS} value={model} onChange={setModel} />
          </LockableField>

          <LockableField locked={budgetLocked} variable="ASSISTANT_TASK_BUDGET_USD" noteId={`${id}-budget-env`} className="max-w-[480px]">
            <Label htmlFor={`${id}-budget`}>Task budget ($)</Label>
            <Input
              id={`${id}-budget`}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              value={budget}
              onChange={(event) => {
                setBudget(event.target.value);
                setBudgetProblem(undefined);
              }}
              aria-invalid={budgetProblem !== undefined}
              aria-describedby={[budgetProblem !== undefined ? `${id}-budget-problem` : `${id}-budget-help`, budgetLocked && `${id}-budget-env`].filter(Boolean).join(" ")}
              className="max-w-[160px] font-mono"
            />
            {budgetProblem !== undefined ? (
              <p id={`${id}-budget-problem`} role="alert" className="m-0 text-xs leading-relaxed text-failed">
                {budgetProblem}
              </p>
            ) : (
              <Hint id={`${id}-budget-help`}>
                Each Task stops at this estimated Cost: from ${TASK_BUDGET_USD.min} to ${TASK_BUDGET_USD.max}.
              </Hint>
            )}
          </LockableField>
        </>
      )}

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
        Check sends Claude one tiny request with the token on its cheapest model, whatever model you pick, which costs a fraction of a cent.
        It checks the token you pasted, or the saved one. Saving never checks by itself.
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

/**
 * One of the model's settings: off, and saying which env-file variable sets
 * it, when the env file does. The rest of the card stays as it is.
 */
function LockableField({
  locked,
  variable,
  noteId,
  className,
  children,
}: {
  locked: boolean;
  variable: AssistantSettingVariable;
  noteId: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <fieldset
      disabled={locked}
      aria-describedby={locked ? noteId : undefined}
      className={cn("m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0 disabled:cursor-not-allowed", className)}
    >
      {children}
      {locked && (
        <p id={noteId} className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
          <FileLock2 aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            Set in the env file (<code className="font-mono">{variable}</code>). Change it there and restart the factory, or remove it to choose
            here.
          </span>
        </p>
      )}
    </fieldset>
  );
}

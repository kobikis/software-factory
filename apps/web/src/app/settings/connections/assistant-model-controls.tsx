"use client";

import type { AssistantModelId, AssistantRuntime, AssistantSettingVariable, ConnectionView } from "@software-factory/foreman";
import {
  ASSISTANT_MODELS,
  DEFAULT_ASSISTANT_MODEL,
  DEFAULT_OLLAMA_URL,
  LOCAL_TASK_LIMITS,
  parseTaskBudget,
  TASK_BUDGET_USD,
} from "@software-factory/foreman/client";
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
  { value: "ollama", label: "Local (Ollama)", hint: "On this machine: private and free" },
];

const SELECT_CLASSES =
  "h-[34px] w-full max-w-[320px] rounded-lg border border-border bg-background px-2.5 font-mono text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

const MODELS = ASSISTANT_MODELS.map(({ id, label, note }) => ({ value: id as AssistantModelId, label, hint: note }));

const ENDPOINT = "/api/connections/assistant-model";

/** What leads a check's result: whether Claude took the token, or nothing when there was nothing to ask it. */
const CHECK_OUTCOME_WORDS = { works: "Token works. ", refused: "Token refused. ", error: "" } as const;

/**
 * The Assistant's model card's controls: the runtime switch; with Claude,
 * its model and Task budget; its own Claude token (sent to the server once,
 * never shown again); Check, which asks Claude only when pressed; and Remove
 * token. On a local model: Ollama's address and the model, picked from what
 * Check Ollama lists. Saving restarts the Assistant if anything changed. A
 * model or budget the env file sets is read-only and names its variable.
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
  const currentAddress = connection.details.localAddress ?? DEFAULT_OLLAMA_URL;
  const currentLocalModel = connection.details.localModel ?? "";
  const [ollamaUrl, setOllamaUrl] = useState(currentAddress);
  const [ollamaModel, setOllamaModel] = useState(currentLocalModel);
  const [localModels, setLocalModels] = useState<readonly string[]>([]);
  const [localCheck, setLocalCheck] = useState<{ ok: boolean; message: string } | undefined>();
  const id = useId();

  // Follows the server once it reports a change, e.g. after a save.
  useEffect(() => setRuntime(current), [current]);
  useEffect(() => setModel(currentModel), [currentModel]);
  useEffect(() => setOllamaUrl(currentAddress), [currentAddress]);
  useEffect(() => setOllamaModel(currentLocalModel), [currentLocalModel]);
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
    const local = runtime === "ollama";
    const reply = await connectionRequest("PUT", ENDPOINT, {
      runtime,
      ...(!local && token.trim() !== "" && { token }),
      ...(claude && !modelLocked && { model }),
      ...(taskBudgetUsd !== undefined && { taskBudgetUsd }),
      ...(local && { ollamaUrl: ollamaUrl.trim() }),
      ...(local && ollamaModel !== "" && { ollamaModel }),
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

  /** Lists Ollama's models at the address given, and tries the picked one with a tiny prompt: on this machine, free. */
  async function checkLocal() {
    setBusy("check");
    setLocalCheck(undefined);
    const reply = await connectionRequest<{ models: string[] }>("POST", `${ENDPOINT}/local-check`, {
      ollamaUrl: ollamaUrl.trim(),
      ...(ollamaModel !== "" && { ollamaModel }),
    });
    setBusy(undefined);
    if (reply.ok) {
      const models = reply.models ?? [];
      setLocalModels(models);
      if (ollamaModel === "" && models.length > 0) setOllamaModel(models[0]!);
      setLocalCheck({ ok: true, message: reply.message ?? "" });
    } else setLocalCheck({ ok: false, message: reply.error });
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

      {runtime === "ollama" ? (
        <LocalModelFields
          id={id}
          ollamaUrl={ollamaUrl}
          onOllamaUrl={(value) => {
            setOllamaUrl(value);
            setLocalModels([]);
          }}
          ollamaModel={ollamaModel}
          onOllamaModel={setOllamaModel}
          models={localModels}
          check={localCheck}
          busy={busy}
          onCheck={checkLocal}
          onSave={save}
        />
      ) : (
        <>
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
        </>
      )}
    </div>
  );
}

/**
 * The local model's fields: Ollama's address (on this machine only) and the
 * model, picked from what Check Ollama lists; what works on it; and its
 * check result.
 */
function LocalModelFields({
  id,
  ollamaUrl,
  onOllamaUrl,
  ollamaModel,
  onOllamaModel,
  models,
  check,
  busy,
  onCheck,
  onSave,
}: {
  id: string;
  ollamaUrl: string;
  onOllamaUrl: (value: string) => void;
  ollamaModel: string;
  onOllamaModel: (value: string) => void;
  models: readonly string[];
  check: { ok: boolean; message: string } | undefined;
  busy: string | undefined;
  onCheck: () => void;
  onSave: () => void;
}) {
  // The saved model stays a choice before Check lists Ollama's models.
  const choices = ollamaModel !== "" && !models.includes(ollamaModel) ? [ollamaModel, ...models] : models;
  return (
    <>
      <p id={`${id}-local-about`} className="m-0 max-w-[560px] text-xs leading-relaxed text-muted-foreground">
        Answers are lower quality than Claude&apos;s, but what the Assistant reads goes only to the model on this machine, through the Assistant
        gateway, never to a model provider. Its answers still go where you asked, Slack and Telegram included. Each Task stops after{" "}
        {LOCAL_TASK_LIMITS.turns} turns or {LOCAL_TASK_LIMITS.minutes} minutes, and costs $0.
      </p>
      <div className="flex max-w-[480px] flex-col gap-1.5">
        <Label htmlFor={`${id}-ollama-url`}>Ollama address</Label>
        <Input
          id={`${id}-ollama-url`}
          autoComplete="off"
          spellCheck={false}
          value={ollamaUrl}
          onChange={(event) => onOllamaUrl(event.target.value)}
          aria-describedby={`${id}-ollama-url-help`}
          className="font-mono"
        />
        <Hint id={`${id}-ollama-url-help`}>On this machine only: http on 127.0.0.1, localhost or [::1]. Ollama listens on {DEFAULT_OLLAMA_URL}.</Hint>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-ollama-model`}>Local model</Label>
        <select
          id={`${id}-ollama-model`}
          value={ollamaModel}
          onChange={(event) => onOllamaModel(event.target.value)}
          aria-describedby={`${id}-ollama-model-help`}
          className={SELECT_CLASSES}
        >
          {choices.length === 0 && <option value="">Check Ollama to list its models</option>}
          {choices.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <Hint id={`${id}-ollama-model-help`}>
          With a model that can use tools: Gmail, Calendar, Drive and memory lookups, and public web pages until a Task reads something private. No web
          search, which would need a provider off this machine. Ollama&apos;s cloud models are refused. Check says whether the model can use tools.
        </Hint>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <Button type="button" size="sm" onClick={onSave} disabled={busy !== undefined}>
          {busy === "save" ? "Saving…" : "Save and restart the Assistant"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCheck} disabled={busy !== undefined} aria-describedby={`${id}-local-check-cost`}>
          {busy === "check" ? "Checking…" : "Check Ollama"}
        </Button>
      </div>
      <Hint id={`${id}-local-check-cost`}>
        Check lists the models Ollama has and runs one tiny prompt on the picked model, locally and free. Saving never checks by itself.
      </Hint>
      <p role="status" aria-label="Ollama check" className={cn("m-0 max-w-[560px] text-xs leading-relaxed", check === undefined && "sr-only")}>
        {check !== undefined && <span className={check.ok ? "text-done" : "text-failed"}>{check.message}</span>}
      </p>
    </>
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

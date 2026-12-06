"use client";

import type { AssistantIsolationChoice, AssistantModelId, AssistantRuntime, AssistantSettingVariable, ConnectionView } from "@software-factory/foreman";
import {
  ANTHROPIC_LEGAL_URL,
  ASSISTANT_ISOLATION_LABELS,
  ASSISTANT_MODELS,
  assistantCredentialNotice,
  CLAUDE_CONSOLE_KEYS_URL,
  DEFAULT_ASSISTANT_ISOLATION,
  DEFAULT_ASSISTANT_MODEL,
  DEFAULT_OLLAMA_URL,
  LOCAL_TASK_LIMITS,
  parseTaskBudget,
  PERSONAL_USE_ONLY,
  TASK_BUDGET_USD,
} from "@software-factory/foreman/client";
import { FileLock2, FlaskConical, Info } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ForTestingFold } from "@/components/ui/for-testing-fold";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { showToast } from "@/lib/show-toast";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { Hint } from "./card-parts";
import { connectionRequest } from "./request";

type AssistantModelView = Extract<ConnectionView, { name: "assistant-model" }>;

type RuntimeChoice = { readonly value: AssistantRuntime; readonly label: string; readonly hint: string };

/** The everyday runtimes. */
const RUNTIMES: readonly RuntimeChoice[] = [
  { value: "agent-sdk", label: "Claude", hint: "The Agent SDK, with its own API key" },
  { value: "ollama", label: "Local (Ollama)", hint: "On this machine: private and free" },
];

/** Canned answers, for trying the factory and for tests: in the card's For testing fold. */
const TESTING_RUNTIMES: readonly RuntimeChoice[] = [{ value: "canned", label: "Canned", hint: "Made-up answers, no cost" }];

/** Where the Assistant runs: its locked-down Docker container, recommended, first. */
const ISOLATIONS: readonly { readonly value: AssistantIsolationChoice; readonly label: string; readonly hint: string }[] = [
  { value: "docker", label: ASSISTANT_ISOLATION_LABELS.docker, hint: "Reaches nothing but its gateway" },
  { value: "process", label: ASSISTANT_ISOLATION_LABELS.process, hint: "Runs as you, without Docker" },
];

const SELECT_CLASSES =
  "h-[34px] w-full max-w-[320px] rounded-lg border border-border bg-background px-2.5 font-mono text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

const MODELS = ASSISTANT_MODELS.map(({ id, label, note }) => ({ value: id as AssistantModelId, label, hint: note }));

const ENDPOINT = "/api/connections/assistant-model";

type CredentialKind = "api-key" | "oauth-token";

/** The two ways the Assistant reaches Claude: an API key, recommended, first; a subscription token, for personal use only. */
const CREDENTIAL_KINDS: readonly { readonly value: CredentialKind; readonly label: string; readonly hint: string }[] = [
  { value: "api-key", label: "Anthropic API key", hint: "Recommended" },
  { value: "oauth-token", label: "Subscription token", hint: "Personal use only" },
];

/** The words for each kind: the field, what it holds, and its buttons. */
const CREDENTIAL_WORDS: Readonly<Record<CredentialKind, { field: string; noun: string; placeholder: string }>> = {
  "api-key": { field: "Anthropic API key", noun: "API key", placeholder: "sk-ant-…" },
  "oauth-token": { field: "Claude subscription token", noun: "token", placeholder: "sk-ant-oat01-…" },
};

/** What leads a check's result: whether Claude took the credential, or nothing when there was nothing to ask it. */
function checkOutcomeWords(outcome: "works" | "refused" | "error", kind: CredentialKind): string {
  const noun = kind === "api-key" ? "API key" : "Token";
  return outcome === "works" ? `${noun} works. ` : outcome === "refused" ? `${noun} refused. ` : "";
}

/**
 * The Assistant's model card's controls: the runtime switch (Claude or a
 * local model; Canned waits in a For testing fold, open, and said plainly,
 * while the Assistant runs on it); with Claude,
 * its model and Task budget; its own Claude credential, an Anthropic API key
 * (recommended, first) or a subscription token (labelled personal use only,
 * with Anthropic's legal page), sent to the server once and never shown
 * again; Check, which asks Claude only when pressed; and Remove. While a
 * subscription token is in use, a note says an API key is recommended. On a local model: Ollama's address and the model, picked from what
 * Check Ollama lists. Saving restarts the Assistant if anything changed. A
 * model or budget the env file sets is read-only and names its variable.
 * "Run the Assistant in" picks its Docker container (recommended) or a
 * process on this Mac, read-only when ASSISTANT_ISOLATION sets it.
 */
export function AssistantModelControls({ connection }: { connection: AssistantModelView }) {
  const current = connection.details.runtime ?? "canned";
  const currentModel = connection.details.model ?? DEFAULT_ASSISTANT_MODEL;
  const currentBudget = String(connection.details.taskBudgetUsd ?? TASK_BUDGET_USD.default);
  const fromEnv = new Set<AssistantSettingVariable>(connection.details.settingsFromEnv ?? []);
  const modelLocked = fromEnv.has("ASSISTANT_MODEL");
  const budgetLocked = fromEnv.has("ASSISTANT_TASK_BUDGET_USD");
  const isolationLocked = fromEnv.has("ASSISTANT_ISOLATION");
  const currentIsolation = connection.details.isolation ?? DEFAULT_ASSISTANT_ISOLATION;
  const [isolation, setIsolation] = useState<AssistantIsolationChoice>(currentIsolation);
  const [runtime, setRuntime] = useState<AssistantRuntime>(current);
  const [model, setModel] = useState<AssistantModelId>(currentModel);
  const [budget, setBudget] = useState(currentBudget);
  const [budgetProblem, setBudgetProblem] = useState<string | undefined>();
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "check" | "remove" | undefined>();
  const [checkResult, setCheckResult] = useState<{ outcome: "works" | "refused" | "error"; kind: CredentialKind; message: string } | undefined>();
  const savedKind: CredentialKind | undefined =
    connection.details.credentials === "api-key" ? "api-key" : connection.details.credentials === "claude-token" ? "oauth-token" : undefined;
  // The kind in use, else the recommended one.
  const [kind, setKind] = useState<CredentialKind>(savedKind ?? "api-key");
  const words = CREDENTIAL_WORDS[kind];
  const notice = assistantCredentialNotice(connection);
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
  useEffect(() => setIsolation(currentIsolation), [currentIsolation]);
  useEffect(() => setOllamaUrl(currentAddress), [currentAddress]);
  useEffect(() => setOllamaModel(currentLocalModel), [currentLocalModel]);
  useEffect(() => {
    if (savedKind !== undefined) setKind(savedKind);
  }, [savedKind]);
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
      ...(!local && secret.trim() !== "" && pastedField(kind, secret)),
      ...(claude && !modelLocked && { model }),
      ...(taskBudgetUsd !== undefined && { taskBudgetUsd }),
      ...(local && { ollamaUrl: ollamaUrl.trim() }),
      ...(local && ollamaModel !== "" && { ollamaModel }),
      ...(!isolationLocked && { isolation }),
    });
    setBusy(undefined);
    if (reply.ok) {
      setSecret("");
      showToast({ kind: "success", title: reply.message ?? "Saved." });
    } else {
      showToast({ kind: "error", title: "Couldn't save the Assistant's model", description: reply.error });
    }
  }

  async function check() {
    setBusy("check");
    setCheckResult(undefined);
    // A pasted credential is checked as the kind picked; with nothing pasted, the one in use.
    const checking = secret.trim() === "" ? (savedKind ?? kind) : kind;
    const reply = await connectionRequest<{ works: boolean }>("POST", `${ENDPOINT}/check`, secret.trim() === "" ? {} : pastedField(kind, secret));
    setBusy(undefined);
    setCheckResult(
      reply.ok ? { outcome: reply.works ? "works" : "refused", kind: checking, message: reply.message ?? "" } : { outcome: "error", kind: checking, message: reply.error },
    );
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
    if (reply.ok) showToast({ kind: "success", title: reply.message ?? "Removed the Assistant's credential." });
    else showToast({ kind: "error", title: `Couldn't remove the ${CREDENTIAL_WORDS[savedKind ?? kind].noun}`, description: reply.error });
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label id={`${id}-runtime`}>Runtime</Label>
        <SegmentedControl labelledBy={`${id}-runtime`} choices={RUNTIMES} value={runtime} onChange={setRuntime} />
        {current === "canned" && (
          <p role="note" aria-label="Canned answers" className={cn("m-0 flex w-fit items-center gap-2 rounded-lg border px-3 py-2 text-sm", TONE_CLASSES.needsYou.border, TONE_CLASSES.needsYou.tint)}>
            <FlaskConical aria-hidden className={cn("size-3.5 shrink-0", TONE_CLASSES.needsYou.text)} />
            Canned answers are on: the Assistant makes up its answers and looks nothing up.
          </p>
        )}
        <ForTestingFold open={current === "canned"} className="mt-1 w-full max-w-[560px]">
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">Canned: made-up answers, with no model and no cost, for trying the factory and for tests.</p>
          <SegmentedControl label="For testing" choices={TESTING_RUNTIMES} value={runtime} onChange={setRuntime} />
        </ForTestingFold>
      </div>

      <LockableField locked={isolationLocked} variable="ASSISTANT_ISOLATION" noteId={`${id}-isolation-env`}>
        <Label id={`${id}-isolation`}>Run the Assistant in</Label>
        <SegmentedControl labelledBy={`${id}-isolation`} choices={ISOLATIONS} value={isolation} onChange={setIsolation} />
        <Hint id={`${id}-isolation-help`}>
          In its Docker container it can&apos;t read your files or reach the internet except through its gateway on this Mac, which holds every
          token. Build its image once with <code className="font-mono">make assistant-image</code>; while Docker isn&apos;t running, the Assistant
          doesn&apos;t answer, and never runs as a process instead. Saving restarts it.
        </Hint>
      </LockableField>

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
          {notice !== undefined && (
            <p role="note" className="m-0 flex max-w-[560px] items-start gap-2 text-xs leading-relaxed text-muted-foreground">
              <Info aria-hidden className="mt-px size-3.5 shrink-0" />
              <span>{notice}</span>
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            <Label id={`${id}-kind`}>Claude credential</Label>
            <SegmentedControl
              labelledBy={`${id}-kind`}
              choices={CREDENTIAL_KINDS}
              value={kind}
              onChange={(next) => {
                setKind(next);
                setSecret("");
                setCheckResult(undefined);
              }}
            />
          </div>

          <div className="flex max-w-[480px] flex-col gap-1.5">
            <Label htmlFor={`${id}-secret`}>{words.field}</Label>
            <Input
              id={`${id}-secret`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={savedKind === kind ? "Saved. Paste a new one to replace it" : words.placeholder}
              aria-describedby={`${id}-secret-help`}
              className="font-mono"
            />
            {kind === "api-key" ? (
              <Hint id={`${id}-secret-help`}>
                Recommended. Make a key in the{" "}
                <a href={CLAUDE_CONSOLE_KEYS_URL} target="_blank" rel="noreferrer" className="font-medium text-link underline">
                  Claude Console
                </a>{" "}
                and paste it; its usage is billed to your Console account. It goes into the Keychain, only the Assistant gateway gets it, and it is
                never shown again. Saving it replaces a saved subscription token.
              </Hint>
            ) : (
              <Hint id={`${id}-secret-help`}>
                <strong className="font-medium text-foreground">{PERSONAL_USE_ONLY}</strong> (
                <a href={ANTHROPIC_LEGAL_URL} target="_blank" rel="noreferrer" className="font-medium text-link underline">
                  Anthropic&apos;s legal and compliance page
                </a>
                ), at your own risk. Run <code className="font-mono">claude setup-token</code> and paste what it prints. It goes into the Keychain, only
                the Assistant gateway gets it, and it is never shown again. Saving it replaces a saved API key.
              </Hint>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="button" size="sm" onClick={save} disabled={busy !== undefined}>
              {busy === "save" ? "Saving…" : "Save and restart the Assistant"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={check} disabled={busy !== undefined} aria-describedby={`${id}-check-cost`}>
              {busy === "check" ? "Checking…" : `Check ${words.noun}`}
            </Button>
            {savedKind !== undefined && (
              <Button type="button" size="sm" variant="outline" onClick={remove} disabled={busy !== undefined}>
                {busy === "remove" ? "Removing…" : `Remove ${CREDENTIAL_WORDS[savedKind].noun}`}
              </Button>
            )}
          </div>
          <Hint id={`${id}-check-cost`}>
            Check sends Claude one tiny request with the {words.noun} on its cheapest model, whatever model you pick, which costs a fraction of a
            cent. It checks the {words.noun} you pasted, or the saved credential. Saving never checks by itself.
          </Hint>
          <p role="status" aria-label="Credential check" className={cn("m-0 text-xs", checkResult === undefined && "sr-only")}>
            {checkResult !== undefined && (
              <span className={checkResult.outcome === "works" ? "text-done" : "text-failed"}>
                {checkOutcomeWords(checkResult.outcome, checkResult.kind)}
                {checkResult.message}
              </span>
            )}
          </p>
        </>
      )}
    </div>
  );
}

/** The request field a pasted credential goes in: `apiKey` or `token`. */
function pastedField(kind: CredentialKind, value: string): { apiKey: string } | { token: string } {
  return kind === "api-key" ? { apiKey: value } : { token: value };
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

import { createHash } from "node:crypto";
import {
  ASSISTANT_RUNTIMES,
  assistantIsolationProblem,
  assistantModelProblem,
  assistantModelWords,
  connectionSecretValueProblem,
  ollamaAddressProblem,
  ollamaModelProblem,
  parseTaskBudget,
  type AssistantIsolationChoice,
  type AssistantModelId,
  type AssistantRuntime,
  type ConnectionChangeReason,
  type StateStore,
} from "@software-factory/foreman";
import { credentialKindProblem, type ClaudeCredential, type ClaudeCredentialCheck } from "./claude-credential-check";
import { connectionChanges, recordConnection, serialQueue, type ConnectorContext } from "./connection-changes";
import {
  ASSISTANT_SETTINGS,
  assistantIsolationValue,
  assistantModelState,
  assistantRuntimeOf,
  assistantSettingValues,
  localModelValues,
  type AssistantRunning,
  type ResolvedConnections,
  type TokenCheck,
} from "./connections";
import type { OllamaCheck, OllamaCheckResult } from "./ollama-check";

export interface AssistantModelConnectionOptions extends ConnectorContext {
  /** Checks a Console API key or a subscription token with Claude, only when the owner asks. */
  readonly checkCredential: ClaudeCredentialCheck;
  /** Checks the local model on Ollama: the models it has, and a tiny prompt to the picked one (on this machine, free). */
  readonly checkOllama: OllamaCheck;
  /** What the running Assistant says it runs (and on Claude, its model and budget), so the card shows that; undefined when it can't say. */
  readonly assistantRunning: () => Promise<AssistantRunning | undefined>;
  /** Where the Assistant last started (its Docker container or a process on this Mac), and in its container why it couldn't, if it couldn't. */
  readonly assistantIsolation?: () => { readonly mode: AssistantIsolationChoice; readonly problem?: string } | undefined;
  /** Where the owner's latest check of the credential in use is kept, so it outlives a restart: the factory's data folder, never the Keychain. */
  readonly checks: StateStore;
}

/** What a change from the card came to: words for the owner, never a secret. */
export type AssistantModelResult = { readonly ok: true; readonly message: string } | { readonly ok: false; readonly status: 400 | 409 | 500; readonly error: string };

export type AssistantTokenCheckResult =
  | { readonly ok: true; readonly works: boolean; readonly message: string }
  | { readonly ok: false; readonly status: 400; readonly error: string };

const RUNTIME_WORDS: Readonly<Record<AssistantRuntime, string>> = {
  canned: "canned answers",
  "agent-sdk": "Claude on the Agent SDK",
  ollama: "a local model on Ollama",
};

/** Where the Assistant restarted, in words. */
const ISOLATION_WORDS: Readonly<Record<AssistantIsolationChoice, string>> = { docker: "in its Docker container", process: "as a process on this Mac" };

/** What the Assistant restarted with and where, in words: canned answers, Claude with its model, budget and credentials, or a local model. */
function restartedWith(connections: ResolvedConnections, movedOrContained: boolean): string {
  const place = assistantIsolationValue(connections.assistantSettings);
  // Where it runs, when that is news: in its container, or just moved back to a process.
  return movedOrContained || place === "docker" ? `${restartedOn(connections)}, ${ISOLATION_WORDS[place]}` : restartedOn(connections);
}

function restartedOn(connections: ResolvedConnections): string {
  const values = connections["assistant-model"].values;
  const runtime = assistantRuntimeOf(values.ASSISTANT_RUNTIME);
  if (runtime === "ollama") return `${RUNTIME_WORDS.ollama} (${localModelValues(values).model}): what it reads goes only to the model on this machine`;
  if (runtime !== "agent-sdk") return RUNTIME_WORDS.canned;
  const { model, taskBudgetUsd } = assistantSettingValues(connections.assistantSettings);
  const credential = credentialInUse(values);
  const withCredential = credential === undefined ? "" : credential.kind === "api-key" ? " and its own Anthropic API key" : " and its own Claude token";
  return `${RUNTIME_WORDS["agent-sdk"]} (${assistantModelWords(model, taskBudgetUsd)})${withCredential}`;
}

/** The Claude credential the Assistant's gateway holds: its API key, which wins as it does there, else its subscription token. */
function credentialInUse(values: ResolvedConnections["assistant-model"]["values"]): ClaudeCredential | undefined {
  if (values.ASSISTANT_ANTHROPIC_API_KEY !== undefined) return { kind: "api-key", value: values.ASSISTANT_ANTHROPIC_API_KEY };
  if (values.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN !== undefined) return { kind: "oauth-token", value: values.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN };
  return undefined;
}

/** The credential pasted in a request, if any: `apiKey` or `token`, never both. */
function pastedCredential(input: { readonly apiKey?: unknown; readonly token?: unknown }): ClaudeCredential | { readonly problem: string } | undefined {
  if (input.apiKey !== undefined && typeof input.apiKey !== "string") return { problem: "The API key must be text." };
  if (input.token !== undefined && typeof input.token !== "string") return { problem: "The token must be text." };
  const apiKey = typeof input.apiKey === "string" && input.apiKey.trim() !== "" ? input.apiKey.trim() : undefined;
  const token = typeof input.token === "string" && input.token.trim() !== "" ? input.token.trim() : undefined;
  if (apiKey !== undefined && token !== undefined) return { problem: "Send the API key or the token, not both: the Assistant keeps one." };
  const credential: ClaudeCredential | undefined =
    apiKey !== undefined ? { kind: "api-key", value: apiKey } : token !== undefined ? { kind: "oauth-token", value: token } : undefined;
  if (credential === undefined) return undefined;
  const problem = credentialProblem(credential);
  return problem === undefined ? credential : { problem };
}

/** The connection secret each kind of credential is kept in. */
const CREDENTIAL_SECRETS = { "api-key": "assistant-anthropic-api-key", "oauth-token": "assistant-claude-token" } as const;

/**
 * The Assistant's model as the Connections page changes it: its runtime
 * (canned, Claude on the Agent SDK, or a local model on Ollama), its own
 * Claude credential (a Console API key, recommended, or a subscription token
 * for personal use only: one at a time), and its local model's address and
 * name, kept as connection secrets. A change restarts the Assistant's
 * process, which reads them from its own env and nowhere else. A credential is checked with Claude only
 * when the owner asks, since a check costs a little. The env file wins: while
 * it sets any of these values, nothing here changes them.
 */
export function createAssistantModelConnection(options: AssistantModelConnectionOptions) {
  const { foreman, secrets, checkCredential, checkOllama, now, checks } = options;
  const serially = serialQueue();
  const changes = connectionChanges(options, "assistant-model", "the Assistant's model");
  /**
   * A check of a pasted credential that isn't saved yet, by fingerprint, in
   * memory only: it becomes the saved check if that credential is saved next.
   */
  let pending: (TokenCheck & { readonly fingerprint: string }) | undefined;

  async function savedCheck(): Promise<TokenCheck | undefined> {
    try {
      const stored = (await checks.load()) as { at?: unknown; works?: unknown } | undefined;
      if (typeof stored?.at !== "string" || Number.isNaN(Date.parse(stored.at)) || typeof stored.works !== "boolean") return undefined;
      return { at: stored.at, works: stored.works };
    } catch (error) {
      console.error("Couldn't read the Assistant's last token check", error);
      return undefined;
    }
  }

  async function keepCheck(check: TokenCheck | undefined): Promise<void> {
    try {
      await checks.save(check ?? null);
    } catch (error) {
      console.error("Couldn't keep the Assistant's last token check", error);
    }
  }

  /** Tells the Foreman the card's state as it is now, with the runtime the running Assistant says it runs. */
  async function report(reason: ConnectionChangeReason): Promise<void> {
    const { connections } = await changes.resolved();
    const running = await options.assistantRunning().catch(() => undefined);
    await recordConnection(
      foreman,
      assistantModelState(connections["assistant-model"], {
        check: await savedCheck(),
        running,
        settings: connections.assistantSettings,
        isolation: options.assistantIsolation?.(),
      }),
      reason,
    );
  }

  return {
    /** Reports the card's state, e.g. when the factory starts. */
    report: (reason: ConnectionChangeReason) => serially(() => report(reason)),

    /**
     * Saves what is given of the runtime, the API key or the token (which
     * replaces the other kind; otherwise the stored one stays), the Claude
     * model and the Task budget, and the local model's
     * address and name, then restarts the Assistant if anything changed. A
     * field the env file sets is refused, and so is an address off this
     * machine or one of Ollama's cloud models.
     */
    save(input: {
      readonly runtime?: unknown;
      readonly apiKey?: unknown;
      readonly token?: unknown;
      readonly model?: unknown;
      readonly taskBudgetUsd?: unknown;
      readonly ollamaUrl?: unknown;
      readonly ollamaModel?: unknown;
      readonly isolation?: unknown;
    }): Promise<AssistantModelResult> {
      return serially(async () => {
        const runtime = input.runtime;
        if (
          runtime === undefined &&
          input.apiKey === undefined &&
          input.token === undefined &&
          input.model === undefined &&
          input.taskBudgetUsd === undefined &&
          input.isolation === undefined
        ) {
          return { ok: false, status: 400, error: "Send the runtime, the model, the Task budget or where the Assistant runs." };
        }
        if (input.isolation !== undefined) {
          const problem = assistantIsolationProblem(input.isolation);
          if (problem !== undefined) return { ok: false, status: 400, error: problem };
        }
        const isolation = input.isolation as AssistantIsolationChoice | undefined;
        if (runtime !== undefined && !(ASSISTANT_RUNTIMES as readonly unknown[]).includes(runtime)) {
          return { ok: false, status: 400, error: `The runtime is ${ASSISTANT_RUNTIMES.slice(0, -1).join(", ")} or ${ASSISTANT_RUNTIMES.at(-1)}.` };
        }
        if (input.ollamaUrl !== undefined) {
          const problem = ollamaAddressProblem(input.ollamaUrl);
          if (problem !== undefined) return { ok: false, status: 400, error: problem };
        }
        if (input.ollamaModel !== undefined) {
          const problem = ollamaModelProblem(input.ollamaModel);
          if (problem !== undefined) return { ok: false, status: 400, error: problem };
        }
        const ollamaUrl = input.ollamaUrl === undefined ? undefined : new URL((input.ollamaUrl as string).trim()).origin;
        const ollamaModel = input.ollamaModel as string | undefined;
        const pasted = pastedCredential(input);
        if (pasted !== undefined && "problem" in pasted) return { ok: false, status: 400, error: pasted.problem };
        if (input.model !== undefined) {
          const problem = assistantModelProblem(input.model);
          if (problem !== undefined) return { ok: false, status: 400, error: problem };
        }
        const model = input.model as AssistantModelId | undefined;
        let taskBudgetUsd: number | undefined;
        if (input.taskBudgetUsd !== undefined) {
          const budget = parseTaskBudget(input.taskBudgetUsd);
          if (!budget.ok) return { ok: false, status: 400, error: budget.error };
          taskBudgetUsd = budget.usd;
        }
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        const { connections } = await changes.resolved();
        const settings = connections.assistantSettings;
        const fieldWords = {
          ASSISTANT_MODEL: "the Assistant's Claude model",
          ASSISTANT_TASK_BUDGET_USD: "the Assistant's Task budget",
          ASSISTANT_ISOLATION: "where the Assistant runs",
        } as const;
        for (const [variable, given] of [["ASSISTANT_MODEL", model], ["ASSISTANT_TASK_BUDGET_USD", taskBudgetUsd], ["ASSISTANT_ISOLATION", isolation]] as const) {
          if (given !== undefined && settings[variable].source === "env") {
            return { ok: false, status: 409, error: `The env file sets ${fieldWords[variable]} (${variable}). Change it there, or remove it to choose it here.` };
          }
        }
        const [storedRuntime, storedApiKey, storedToken, storedOllamaUrl, storedOllamaModel] = await Promise.all([
          secrets.read("assistant-runtime"),
          secrets.read("assistant-anthropic-api-key"),
          secrets.read("assistant-claude-token"),
          secrets.read("assistant-ollama-url"),
          secrets.read("assistant-ollama-model"),
        ]);
        if (runtime === "agent-sdk" && pasted === undefined && storedApiKey === undefined && storedToken === undefined) {
          return { ok: false, status: 400, error: "Paste the Assistant's API key (or a subscription token) first: on Claude it needs credentials of its own." };
        }
        const stored = { "api-key": storedApiKey, "oauth-token": storedToken };
        if (runtime === "ollama" && ollamaModel === undefined && storedOllamaModel === undefined) {
          return { ok: false, status: 400, error: "Pick the local model first: Check lists the models Ollama has." };
        }
        // The model and budget are compared as the Assistant would run with them: nothing stored is the default.
        const current = assistantSettingValues(settings);
        const changed = {
          runtime: runtime !== undefined && storedRuntime !== runtime,
          // A new credential, or the same one while the other kind is kept too: the Assistant keeps one at a time.
          credential:
            pasted !== undefined &&
            (pasted.value !== stored[pasted.kind] || stored[pasted.kind === "api-key" ? "oauth-token" : "api-key"] !== undefined),
          model: model !== undefined && model !== current.model,
          taskBudgetUsd: taskBudgetUsd !== undefined && taskBudgetUsd !== current.taskBudgetUsd,
          ollamaUrl: ollamaUrl !== undefined && ollamaUrl !== storedOllamaUrl,
          ollamaModel: ollamaModel !== undefined && ollamaModel !== storedOllamaModel,
          isolation: isolation !== undefined && isolation !== assistantIsolationValue(settings),
        };
        if (!Object.values(changed).some(Boolean)) return { ok: true, message: "Nothing changed, so the Assistant didn't restart." };
        if (changed.runtime) await secrets.write("assistant-runtime", runtime as AssistantRuntime);
        if (changed.credential) {
          const credential = pasted!;
          await secrets.write(CREDENTIAL_SECRETS[credential.kind], credential.value);
          await secrets.delete(CREDENTIAL_SECRETS[credential.kind === "api-key" ? "oauth-token" : "api-key"]);
          // The last check was of the old credential; a check of this one, made before saving it, carries over.
          await keepCheck(pending?.fingerprint === fingerprint(credential) ? { at: pending.at, works: pending.works } : undefined);
        }
        if (changed.model) await secrets.write(ASSISTANT_SETTINGS.ASSISTANT_MODEL, model!);
        if (changed.taskBudgetUsd) await secrets.write(ASSISTANT_SETTINGS.ASSISTANT_TASK_BUDGET_USD, String(taskBudgetUsd));
        if (changed.ollamaUrl) await secrets.write("assistant-ollama-url", ollamaUrl!);
        if (changed.ollamaModel) await secrets.write("assistant-ollama-model", ollamaModel!);
        if (changed.isolation) await secrets.write(ASSISTANT_SETTINGS.ASSISTANT_ISOLATION, isolation!);
        pending = undefined;
        const problem = await changes.restartAssistant();
        await report("changed");
        if (problem !== undefined) return { ok: false, status: 500, error: `Saved, but ${problem}` };
        return { ok: true, message: `Saved. The Assistant restarted with ${restartedWith((await changes.resolved()).connections, changed.isolation)}.` };
      });
    },

    /** Forgets the credential (API key or token) and the runtime, so the Assistant restarts canned. */
    remove(): Promise<AssistantModelResult> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        await Promise.all([secrets.delete("assistant-anthropic-api-key"), secrets.delete("assistant-claude-token"), secrets.delete("assistant-runtime")]);
        await keepCheck(undefined);
        pending = undefined;
        const problem = await changes.restartAssistant();
        await report("disconnected");
        if (problem !== undefined) return { ok: false, status: 500, error: `Removed, but ${problem}` };
        return { ok: true, message: "Removed the Assistant's credential. It restarted with canned answers." };
      });
    },

    /**
     * Checks the local model on Ollama at `ollamaUrl` (the saved address, or
     * Ollama's own default, when none is given): the models it has, and with
     * `ollamaModel` one tiny prompt to that model. Only on this machine, and
     * free. It saves and restarts nothing.
     */
    async checkLocal(input: { readonly ollamaUrl?: unknown; readonly ollamaModel?: unknown }): Promise<OllamaCheckResult> {
      const { connections } = await changes.resolved();
      const address = input.ollamaUrl ?? localModelValues(connections["assistant-model"].values).address;
      const problem = ollamaAddressProblem(address) ?? (input.ollamaModel === undefined ? undefined : ollamaModelProblem(input.ollamaModel));
      if (problem !== undefined) return { ok: false, status: 400, error: problem };
      return checkOllama(new URL((address as string).trim()).origin, input.ollamaModel as string | undefined);
    },

    /**
     * Checks the pasted API key or token, or the credential in use when none
     * is given, with one minimal request to Claude. It restarts nothing; the
     * card shows the result once the checked credential is the one in use.
     */
    check(input: { readonly apiKey?: unknown; readonly token?: unknown }): Promise<AssistantTokenCheckResult> {
      return serially(async () => {
        const pasted = pastedCredential(input);
        if (pasted !== undefined && "problem" in pasted) return { ok: false, status: 400, error: pasted.problem };
        const { connections } = await changes.resolved();
        const inUse = credentialInUse(connections["assistant-model"].values);
        const credential = pasted ?? inUse;
        if (credential === undefined) return { ok: false, status: 400, error: "There's nothing to check: paste an API key or a token first." };
        const problem = credentialProblem(credential);
        if (problem !== undefined) return { ok: false, status: 400, error: problem };
        const result = await checkCredential(credential);
        const check: TokenCheck = { at: now().toISOString(), works: result.ok };
        if (inUse !== undefined && credential.kind === inUse.kind && credential.value === inUse.value) await keepCheck(check);
        else pending = { ...check, fingerprint: fingerprint(credential) };
        await report("checked");
        return { ok: true, works: result.ok, message: result.message };
      });
    },
  };
}

export type AssistantModelConnection = ReturnType<typeof createAssistantModelConnection>;

/** A credential's fingerprint, to tell whether a pasted one checked earlier is the one being saved. Kept in memory only. */
function fingerprint(credential: ClaudeCredential): string {
  return createHash("sha256").update(`${credential.kind}:${credential.value}`).digest("hex");
}

/** Why `credential` can't be the Assistant's Claude credential of its kind, if it can't. The words never repeat it. */
function credentialProblem(credential: ClaudeCredential): string | undefined {
  return credentialKindProblem(credential) ?? connectionSecretValueProblem(credential.value);
}

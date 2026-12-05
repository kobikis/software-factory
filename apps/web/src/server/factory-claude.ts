import { connectionSecretValueProblem, type ConnectionChangeReason, type StateStore } from "@software-factory/foreman";
import { apiKeyProblem, isSubscriptionToken, type ClaudeCredentialCheck } from "./claude-credential-check";
import { connectionChanges, recordConnection, serialQueue, type ConnectionEnvContext } from "./connection-changes";
import { factoryClaudeState, type TokenCheck } from "./connections";

/**
 * Claude for the factory (README "Connections"): the owner pastes an
 * Anthropic API key, the factory checks it with Claude before keeping
 * anything, and keeps it as the connection secret `factory-anthropic-api-key`.
 * From then on, every Run that starts gets it through the sandbox gateway,
 * and the Supervisor uses it, without a restart: both read the connection
 * env when a Run starts. Runs already working keep the credential they
 * started with. The env file wins: while it sets ANTHROPIC_API_KEY or
 * CLAUDE_CODE_OAUTH_TOKEN, the card is read-only. The card takes no
 * subscription token: that is the env file's alone.
 */

export interface FactoryClaudeConnectionOptions extends ConnectionEnvContext {
  /** Checks an API key with Claude (one tiny request, sent as x-api-key), only when the owner asks or connects. */
  readonly checkCredential: ClaudeCredentialCheck;
  /** Where the owner's last check of the card's key is kept: the factory's data folder, never the key. */
  readonly checks: StateStore;
}

/** A change from the card: words for the owner, never the key. `keyProblem` says why a pasted key isn't kept. */
export type FactoryClaudeResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly status: 400 | 409; readonly error: string }
  | { readonly ok: false; readonly status: 422; readonly keyProblem: string };

/** What the card's Check shows: whether Claude took the key, in words. */
export type FactoryClaudeCheck = { readonly ok: true; readonly works: boolean; readonly message: string } | Exclude<FactoryClaudeResult, { ok: true }>;

const SECRET = "factory-anthropic-api-key";

/** Why `value` can't be the factory's API key, if it can't: the card's own words, which never repeat it. */
export function factoryKeyProblem(value: string): string | undefined {
  if (isSubscriptionToken(value)) {
    return "That's a Claude subscription token, which this card doesn't take: it takes an Anthropic API key (they start sk-ant-). Make one in the Claude Console.";
  }
  return apiKeyProblem(value) ?? connectionSecretValueProblem(value);
}

/**
 * The card's server side: check a key, connect, disconnect, one change at a
 * time. Each check, connect and disconnect records a ConnectionChanged event
 * (`checked`, `connected`, `disconnected`, and `refused` for a pasted key it
 * doesn't keep), never the key.
 */
export function createFactoryClaudeConnection(options: FactoryClaudeConnectionOptions) {
  const { foreman, secrets, checkCredential, checks, now } = options;
  const serially = serialQueue();
  const changes = connectionChanges(options, "factory-claude", "the factory's Claude credential");

  async function savedCheck(): Promise<TokenCheck | undefined> {
    try {
      const stored = (await checks.load()) as { at?: unknown; works?: unknown } | undefined;
      if (typeof stored?.at !== "string" || Number.isNaN(Date.parse(stored.at)) || typeof stored.works !== "boolean") return undefined;
      return { at: stored.at, works: stored.works };
    } catch (error) {
      console.error("Couldn't read the last check of the factory's API key", error);
      return undefined;
    }
  }

  async function keepCheck(check: TokenCheck | undefined): Promise<void> {
    try {
      await checks.save(check ?? null);
    } catch (error) {
      console.error("Couldn't keep the last check of the factory's API key", error);
    }
  }

  async function report(reason: ConnectionChangeReason): Promise<void> {
    const { connections } = await changes.resolved();
    await recordConnection(foreman, factoryClaudeState(connections["factory-claude"], await savedCheck()), reason);
  }

  /** Records that the card refused a pasted key (its state unchanged, never the key), and answers with why. */
  async function refused<R extends Exclude<FactoryClaudeResult, { ok: true }>>(refusal: R): Promise<R> {
    if ("keyProblem" in refusal) await report("refused");
    return refusal;
  }

  /** The pasted key, trimmed, or why it can't be one (empty, not an API key). */
  function pasted(input: { readonly apiKey?: unknown }): { key: string } | Exclude<FactoryClaudeResult, { ok: true }> | undefined {
    if (input.apiKey !== undefined && typeof input.apiKey !== "string") return { ok: false, status: 400, error: "The API key must be text." };
    const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    if (key === "") return undefined;
    const problem = factoryKeyProblem(key);
    return problem === undefined ? { key } : { ok: false, status: 422, keyProblem: problem };
  }

  return {
    /** Reports the card's state, e.g. when the factory starts. */
    report: (reason: ConnectionChangeReason) => serially(() => report(reason)),

    /**
     * Checks the pasted key, or the saved one when none is pasted, with one
     * tiny request to Claude. A check of the saved key is kept: if Claude
     * refused it, the card needs attention.
     */
    check(input: { readonly apiKey?: unknown }): Promise<FactoryClaudeCheck> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        const given = pasted(input);
        if (given !== undefined && !("key" in given)) return refused(given);
        const saved = (await changes.resolved()).connections["factory-claude"].values.ANTHROPIC_API_KEY;
        const key = given?.key ?? saved;
        if (key === undefined) return { ok: false, status: 400, error: "There's nothing to check: paste an API key first." };
        const result = await checkCredential({ kind: "api-key", value: key });
        if (key === saved) await keepCheck({ at: now().toISOString(), works: result.ok });
        await report("checked");
        return { ok: true, works: result.ok, message: result.message };
      });
    },

    /** Checks the key with Claude again and keeps it only if Claude took it; new Runs and the Supervisor get it from then on. */
    connect(input: { readonly apiKey?: unknown }): Promise<FactoryClaudeResult> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        const given = pasted(input);
        if (given === undefined) return { ok: false, status: 400, error: "Paste the API key first." };
        if (!("key" in given)) return refused(given);
        const result = await checkCredential({ kind: "api-key", value: given.key });
        if (!result.ok) return refused({ ok: false, status: 422, keyProblem: result.message });
        await secrets.write(SECRET, given.key);
        await keepCheck({ at: now().toISOString(), works: true });
        await changes.refreshConnectionEnv();
        await report("connected");
        return {
          ok: true,
          message: "Connected. Every Run that starts from now on, and the Supervisor, use this key; Runs already working keep the credential they started with.",
        };
      });
    },

    /** Deletes the key: new real Runs are refused until there is one again. Runs already working keep theirs. */
    disconnect(): Promise<FactoryClaudeResult> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        await secrets.delete(SECRET);
        await keepCheck(undefined);
        await changes.refreshConnectionEnv();
        await report("disconnected");
        return {
          ok: true,
          message:
            "Disconnected. The factory's API key is deleted here; new real Runs are refused until there's a key again. Delete it in the Claude Console too if you won't use it again.",
        };
      });
    },
  };
}

export type FactoryClaudeConnection = ReturnType<typeof createFactoryClaudeConnection>;

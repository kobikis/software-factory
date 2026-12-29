import { connectionSecretValueProblem, type ConnectionChangeReason, type ConnectionReport, type ConnectionSecretName, type StateStore } from "@software-factory/foreman";
import { connectionChanges, recordConnection, serialQueue, type ConnectorContext } from "./connection-changes";
import type { FactoryConnectionName, ResolvedConnection, TokenCheck } from "./connections";

/**
 * The server side of a card that holds one API key (README "Connections"):
 * Claude for the factory, and Codex. The key is checked with its company
 * before anything is kept, lives in the connection secrets, and reaches what
 * uses it through the connection env. The env file wins: while it sets the
 * connection, the card is read-only.
 */

/** What makes one such card its own. No text of it ever holds a key. */
export interface ApiKeyKind {
  readonly name: FactoryConnectionName;
  /** Names it in an error, e.g. "the factory's Claude credential". */
  readonly what: string;
  readonly secret: ConnectionSecretName;
  /** The env variable its key goes by. */
  readonly variable: string;
  /** Why a pasted value can't be its key, if it can't. */
  readonly problem: (value: string) => string | undefined;
  /** Asks its company whether it takes the key. */
  readonly check: (key: string) => Promise<{ readonly ok: boolean; readonly message: string }>;
  /** Its card's state from its values and the owner's last check. */
  readonly state: (connection: ResolvedConnection, check?: TokenCheck) => ConnectionReport;
  /** What the owner is told once it is connected, and once it is disconnected. */
  readonly connected: string;
  readonly disconnected: string;
}

export interface ApiKeyConnectionOptions extends ConnectorContext {
  /** Where the owner's last check of the card's key is kept: the factory's data folder, never the key. */
  readonly checks: StateStore;
}

/** A change from the card: words for the owner, never the key. `keyProblem` says why a pasted key isn't kept. */
export type ApiKeyResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly status: 400 | 409; readonly error: string }
  | { readonly ok: false; readonly status: 422; readonly keyProblem: string };

/** What the card's Check shows: whether the key was taken, in words. */
export type ApiKeyCheck = { readonly ok: true; readonly works: boolean; readonly message: string } | Exclude<ApiKeyResult, { ok: true }>;

/**
 * The card's server side: check a key, connect, disconnect, one change at a
 * time. Each check, connect and disconnect records a ConnectionChanged event
 * (`checked`, `connected`, `disconnected`, and `refused` for a pasted key it
 * doesn't keep), never the key.
 */
export function createApiKeyConnection(options: ApiKeyConnectionOptions, kind: ApiKeyKind) {
  const { foreman, secrets, checks, now } = options;
  const serially = serialQueue();
  const changes = connectionChanges(options, kind.name, kind.what);

  async function savedCheck(): Promise<TokenCheck | undefined> {
    try {
      const stored = (await checks.load()) as { at?: unknown; works?: unknown } | undefined;
      if (typeof stored?.at !== "string" || Number.isNaN(Date.parse(stored.at)) || typeof stored.works !== "boolean") return undefined;
      return { at: stored.at, works: stored.works };
    } catch (error) {
      console.error(`Couldn't read the last check of ${kind.what}`, error);
      return undefined;
    }
  }

  async function keepCheck(check: TokenCheck | undefined): Promise<void> {
    try {
      await checks.save(check ?? null);
    } catch (error) {
      console.error(`Couldn't keep the last check of ${kind.what}`, error);
    }
  }

  async function report(reason: ConnectionChangeReason): Promise<void> {
    const { connections } = await changes.resolved();
    await recordConnection(foreman, kind.state(connections[kind.name], await savedCheck()), reason);
  }

  /** Records that the card refused a pasted key (its state unchanged, never the key), and answers with why. */
  async function refused<R extends Exclude<ApiKeyResult, { ok: true }>>(refusal: R): Promise<R> {
    if ("keyProblem" in refusal) await report("refused");
    return refusal;
  }

  /** The pasted key, trimmed, or why it can't be one (empty, not an API key). */
  function pasted(input: { readonly apiKey?: unknown }): { key: string } | Exclude<ApiKeyResult, { ok: true }> | undefined {
    if (input.apiKey !== undefined && typeof input.apiKey !== "string") return { ok: false, status: 400, error: "The API key must be text." };
    const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
    if (key === "") return undefined;
    const problem = (kind.problem(key) ?? connectionSecretValueProblem(key));
    return problem === undefined ? { key } : { ok: false, status: 422, keyProblem: problem };
  }

  return {
    /** Reports the card's state, e.g. when the factory starts. */
    report: (reason: ConnectionChangeReason) => serially(() => report(reason)),

    /**
     * Checks the pasted key, or the saved one when none is pasted, with its
     * company. A check of the saved key is kept: if the key was refused, the
     * card needs attention.
     */
    check(input: { readonly apiKey?: unknown }): Promise<ApiKeyCheck> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        const given = pasted(input);
        if (given !== undefined && !("key" in given)) return refused(given);
        const saved = (await changes.resolved()).connections[kind.name].values[kind.variable];
        const key = given?.key ?? saved;
        if (key === undefined) return { ok: false, status: 400, error: "There's nothing to check: paste an API key first." };
        const result = await kind.check(key);
        if (key === saved) await keepCheck({ at: now().toISOString(), works: result.ok });
        await report("checked");
        return { ok: true, works: result.ok, message: result.message };
      });
    },

    /** Checks the key again and keeps it only if it was taken; what uses it gets it from then on, without a restart. */
    connect(input: { readonly apiKey?: unknown }): Promise<ApiKeyResult> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        const given = pasted(input);
        if (given === undefined) return { ok: false, status: 400, error: "Paste the API key first." };
        if (!("key" in given)) return refused(given);
        const result = await kind.check(given.key);
        if (!result.ok) return refused({ ok: false, status: 422, keyProblem: result.message });
        await secrets.write(kind.secret, given.key);
        await keepCheck({ at: now().toISOString(), works: true });
        await changes.refreshConnectionEnv();
        await report("connected");
        return {
          ok: true,
          message: kind.connected,
        };
      });
    },

    /** Deletes the key. Runs already working keep theirs. */
    disconnect(): Promise<ApiKeyResult> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        await secrets.delete(kind.secret);
        await keepCheck(undefined);
        await changes.refreshConnectionEnv();
        await report("disconnected");
        return {
          ok: true,
          message: kind.disconnected,
        };
      });
    },
  };
}

export type ApiKeyConnection = ReturnType<typeof createApiKeyConnection>;


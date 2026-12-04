import {
  ASSISTANT_RUNTIMES,
  connectionSecretValueProblem,
  errorText,
  type AssistantRuntime,
  type ConnectionSecrets,
  type Foreman,
} from "@software-factory/foreman";
import type { ClaudeTokenCheck } from "./claude-token-check";
import { assistantModelState, effectiveEnv, reportConnections, resolveConnections, tokenFingerprint, type TokenCheck } from "./connections";

type Env = Readonly<Record<string, string | undefined>>;

export interface AssistantModelConnectionOptions {
  readonly foreman: Foreman;
  /** Where the card's values are kept: the Keychain in production. */
  readonly secrets: ConnectionSecrets;
  /** The env file's values, which win over the Keychain's. */
  readonly env: () => Env;
  /** Hands the env with connection values filled in to whatever starts processes with it (the Assistant's launcher). */
  readonly setConnectionEnv: (env: Env) => void;
  /** Stops the Assistant's process and starts it again, with the connection env as it is now. */
  readonly restartAssistant: () => Promise<void>;
  readonly checkToken: ClaudeTokenCheck;
  readonly now: () => Date;
}

/** What a change from the card came to: words for the owner, never a secret. */
export type AssistantModelResult = { readonly ok: true; readonly message: string } | { readonly ok: false; readonly status: 400 | 409 | 500; readonly error: string };

export type AssistantTokenCheckResult =
  | { readonly ok: true; readonly works: boolean; readonly message: string }
  | { readonly ok: false; readonly status: 400; readonly error: string };

const RUNTIME_WORDS: Readonly<Record<AssistantRuntime, string>> = { canned: "canned answers", "agent-sdk": "Claude on the Agent SDK" };

/**
 * The Assistant's model as the Connections page changes it: its runtime
 * (canned or Claude on the Agent SDK) and its own Claude token, kept as
 * connection secrets. A change restarts the Assistant's process, which reads
 * them from its own env and nowhere else. A token is checked with Claude only
 * when the owner asks, since a check costs a little. The env file wins: while
 * it sets any of these values, nothing here changes them.
 */
export function createAssistantModelConnection(options: AssistantModelConnectionOptions) {
  const { foreman, secrets, checkToken, now } = options;
  /** The owner's latest check, of whichever token: kept in memory only, so a restart of the factory forgets it. */
  let lastCheck: TokenCheck | undefined;
  /** One change at a time, so two saves never interleave their writes and restarts. */
  let queue: Promise<unknown> = Promise.resolve();
  const serially = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  async function resolved() {
    const env = options.env();
    return { env, connections: await resolveConnections(env, secrets) };
  }

  /** Refused while the env file sets the Assistant's model. */
  async function envRefusal(): Promise<AssistantModelResult | undefined> {
    const model = (await resolved()).connections["assistant-model"];
    if (model.source !== "env") return undefined;
    return {
      ok: false,
      status: 409,
      error: `The env file sets the Assistant's model (${Object.keys(model.values).join(", ")}). Change it there, or remove it to manage it here.`,
    };
  }

  /** Gives the Assistant its values as they are now, restarts it, and tells the Foreman the card's state. */
  async function apply(): Promise<string | undefined> {
    const { env, connections } = await resolved();
    options.setConnectionEnv(effectiveEnv(env, connections));
    let problem: string | undefined;
    try {
      await options.restartAssistant();
    } catch (error) {
      // The Assistant's launcher says why without naming a value.
      problem = `The Assistant couldn't restart: ${errorText(error)}`;
    }
    await reportConnections(foreman, [assistantModelState(connections["assistant-model"], lastCheck)]);
    return problem;
  }

  return {
    /** Saves the runtime, and the token if one is given (otherwise the stored one stays), then restarts the Assistant if anything changed. */
    save(input: { readonly runtime?: unknown; readonly token?: unknown }): Promise<AssistantModelResult> {
      return serially(async () => {
        const runtime = input.runtime;
        if (!(ASSISTANT_RUNTIMES as readonly unknown[]).includes(runtime)) return { ok: false, status: 400, error: "The runtime is canned or agent-sdk." };
        const token = typeof input.token === "string" && input.token.trim() !== "" ? input.token.trim() : undefined;
        if (input.token !== undefined && typeof input.token !== "string") return { ok: false, status: 400, error: "The token must be text." };
        if (token !== undefined) {
          const problem = tokenProblem(token);
          if (problem !== undefined) return { ok: false, status: 400, error: problem };
        }
        const refusal = await envRefusal();
        if (refusal) return refusal;
        const [storedRuntime, storedToken, storedApiKey] = await Promise.all([
          secrets.read("assistant-runtime"),
          secrets.read("assistant-claude-token"),
          secrets.read("assistant-api-key"),
        ]);
        if (runtime === "agent-sdk" && token === undefined && storedToken === undefined && storedApiKey === undefined) {
          return { ok: false, status: 400, error: "Paste the Assistant's Claude token first: on Claude it needs credentials of its own." };
        }
        if (storedRuntime === runtime && (token === undefined || token === storedToken)) {
          return { ok: true, message: "Nothing changed, so the Assistant didn't restart." };
        }
        await secrets.write("assistant-runtime", runtime as AssistantRuntime);
        if (token !== undefined) await secrets.write("assistant-claude-token", token);
        const problem = await apply();
        if (problem !== undefined) return { ok: false, status: 500, error: `Saved, but ${problem.charAt(0).toLowerCase()}${problem.slice(1)}` };
        const withToken = runtime === "agent-sdk" && (token ?? storedToken) !== undefined ? " and its own Claude token" : "";
        return { ok: true, message: `Saved. The Assistant restarted with ${RUNTIME_WORDS[runtime as AssistantRuntime]}${withToken}.` };
      });
    },

    /** Forgets the token and the runtime, so the Assistant restarts canned. */
    remove(): Promise<AssistantModelResult> {
      return serially(async () => {
        const refusal = await envRefusal();
        if (refusal) return refusal;
        await Promise.all([secrets.delete("assistant-claude-token"), secrets.delete("assistant-api-key"), secrets.delete("assistant-runtime")]);
        const problem = await apply();
        if (problem !== undefined) return { ok: false, status: 500, error: `Removed, but ${problem.charAt(0).toLowerCase()}${problem.slice(1)}` };
        return { ok: true, message: "Removed the Assistant's token. It restarted with canned answers." };
      });
    },

    /**
     * Checks `token`, or the token in use when none is given, with one minimal
     * request to Claude. It restarts nothing; the card shows the result once
     * the checked token is the one in use.
     */
    check(input: { readonly token?: unknown }): Promise<AssistantTokenCheckResult> {
      return serially(async () => {
        const pasted = typeof input.token === "string" && input.token.trim() !== "" ? input.token.trim() : undefined;
        const { connections } = await resolved();
        const token = pasted ?? connections["assistant-model"].values.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN;
        if (token === undefined) return { ok: false, status: 400, error: "There's no token to check: paste one first." };
        const problem = tokenProblem(token);
        if (problem !== undefined) return { ok: false, status: 400, error: problem };
        const result = await checkToken(token);
        lastCheck = { fingerprint: tokenFingerprint(token), at: now().toISOString(), works: result.ok };
        await reportConnections(foreman, [assistantModelState(connections["assistant-model"], lastCheck)]);
        return { ok: true, works: result.ok, message: result.message };
      });
    },

    /** The latest check, for the state the server reports at other times. */
    lastCheck(): TokenCheck | undefined {
      return lastCheck;
    },
  };
}

export type AssistantModelConnection = ReturnType<typeof createAssistantModelConnection>;

/** Why `token` can't be the Assistant's Claude token, if it can't. The words never repeat it. */
function tokenProblem(token: string): string | undefined {
  if (token.startsWith("sk-ant-api")) return "That's a Console API key, not a Claude token. Make a token with `claude setup-token`.";
  return connectionSecretValueProblem(token);
}

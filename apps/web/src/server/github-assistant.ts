import {
  connectionSecretValueProblem,
  GITHUB_CHECKED_PERMISSIONS,
  githubNotificationsTokenMessage,
  isGitHubRepo,
  githubTokenMessage,
  type ConnectionChangeReason,
  type ConnectionSecrets,
  type GitHubAssistantConnectionDetails,
} from "@software-factory/foreman";
import { connectionChanges, recordConnection, serialQueue, type ConnectorContext, type Env } from "./connection-changes";
import { GITHUB_NOTIFICATIONS_SECRET, GITHUB_NOTIFICATIONS_VARIABLE, githubState } from "./connections";
import { fakeGitHubAssistantOn } from "./fake-github-flag";
import { checkGitHubNotificationsToken, checkGitHubToken, type GitHubApi, type GitHubGrant } from "./github-token-check";

/**
 * GitHub for the Assistant (README "GitHub for the Assistant"): the owner
 * pastes a fine-grained personal access token, the factory checks it with
 * GitHub before keeping anything, and keeps it as the connection secret
 * `github-assistant-token`, which reaches only the Assistant gateway
 * (ADR-0004, amendment "GitHub for the Assistant"). ASSISTANT_GITHUB_TOKEN in the env file wins and
 * makes the card read-only. An optional second token, a classic one with
 * only the `notifications` scope (GitHub's notifications API takes classic
 * tokens only), is checked and kept the same way as
 * `github-assistant-notifications-token`; ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN
 * in the env file wins over it.
 */

/**
 * The env the Assistant and its gateway are launched from, as far as GitHub
 * goes: ASSISTANT_GITHUB_API_BASE points the gateway at the test-only fake
 * GitHub, so it is dropped unless the factory runs with that fake
 * (FACTORY_FAKE_GITHUB_ASSISTANT=1): a stray value in the env file can't send
 * a real token anywhere but GitHub.
 */
export function githubLaunchEnv(env: Env): Env {
  const { ASSISTANT_GITHUB_API_BASE: base, ...rest } = env;
  return fakeGitHubAssistantOn(env) && base !== undefined ? { ...rest, ASSISTANT_GITHUB_API_BASE: base } : rest;
}

export interface GitHubAssistantConnectionOptions extends ConnectorContext {
  /** GitHub's API, for the token check; the fake GitHub's in the tests. */
  readonly api: GitHubApi;
}

/** A change from the card: words for the owner, never the token. `tokenProblem` says why a token isn't kept. */
export type GitHubAssistantResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly status: 400 | 409 | 500; readonly error: string }
  | { readonly ok: false; readonly status: 422; readonly tokenProblem: string };

/** What the card's Check shows: whose the token is, which repos it reaches and what it can read. */
export type GitHubAssistantCheck = ({ readonly ok: true } & GitHubGrant) | Exclude<GitHubAssistantResult, { ok: true }>;

/** The check's findings from where they are kept, if they are there and whole. */
export function parseGitHubGrant(stored: string | undefined): GitHubAssistantConnectionDetails | undefined {
  if (stored === undefined) return undefined;
  try {
    const { login, repos, repoCount, moreRepos, permissions, missing, checkedOn, checkedOnPublic, emptyRepo } = JSON.parse(stored) as Record<string, unknown>;
    const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");
    const known = (value: unknown): value is GitHubGrant["permissions"] =>
      strings(value) && value.every((item) => (GITHUB_CHECKED_PERMISSIONS as readonly string[]).includes(item));
    if (typeof login !== "string" || !strings(repos) || typeof repoCount !== "number" || !known(permissions)) return undefined;
    return {
      login,
      repos,
      repoCount,
      ...(moreRepos === true && { moreRepos: true }),
      permissions,
      ...(known(missing) && missing.length > 0 && { missing }),
      // A grant kept before the check named its repo has none.
      ...(isGitHubRepo(checkedOn) && { checkedOn }),
      ...(checkedOnPublic === true && { checkedOnPublic: true }),
      ...(emptyRepo === true && { emptyRepo: true }),
    };
  } catch {
    return undefined;
  }
}

async function readGrant(secrets: ConnectionSecrets): Promise<GitHubAssistantConnectionDetails> {
  return parseGitHubGrant(await secrets.read("github-assistant-grant")) ?? {};
}

/**
 * The GitHub card's server side: check a token, connect, disconnect, one
 * change at a time. Each records a ConnectionChanged event (`checked`,
 * `connected`, `disconnected`) carrying what the check found, never the token.
 */
export function createGitHubAssistantConnection(options: GitHubAssistantConnectionOptions) {
  const { foreman, secrets, api } = options;
  const serially = serialQueue();
  const changes = connectionChanges(options, "github-assistant", "GitHub for the Assistant");

  /**
   * Tells the Foreman the card's state as it is now, following what the
   * running Assistant says of GitHub. `follow` is the factory following the
   * Assistant by itself: recorded only if the card changes, as `refused` when
   * GitHub refused one of its tokens.
   */
  async function report(reason: ConnectionChangeReason | "follow"): Promise<void> {
    const { connections } = await changes.resolved();
    const assistant = foreman.assistantGitHub();
    const state = githubState(connections["github-assistant"], await readGrant(secrets), connections.githubNotifications, assistant);
    if (reason !== "follow") await recordConnection(foreman, state, reason);
    else await recordConnection(foreman, state, state.problem !== undefined ? "refused" : "changed", { onlyIfChanged: true });
  }

  // The Assistant says when GitHub refuses one of its tokens, and again after each restart: the card follows, recording only a change.
  foreman.subscribe((event) => {
    if (event.type !== "AssistantGitHubReported") return;
    serially(() => report("follow")).catch((error: unknown) => console.error("Couldn't report GitHub for the Assistant's state", error));
  });

  /** Refused while the env file sets the notifications token, or while GitHub itself isn't connected from the card. */
  async function notificationsRefusal(): Promise<Exclude<GitHubAssistantResult, { ok: true }> | undefined> {
    const refusal = await changes.envRefusal();
    if (refusal) return refusal;
    const { connections } = await changes.resolved();
    if (connections.githubNotifications.source === "env") {
      return {
        ok: false,
        status: 409,
        error: `The env file sets the notifications token (${GITHUB_NOTIFICATIONS_VARIABLE}). Change it there, or remove it to manage it here.`,
      };
    }
    if (connections["github-assistant"].values.ASSISTANT_GITHUB_TOKEN === undefined) {
      return { ok: false, status: 409, error: "Connect GitHub for the Assistant first, then add its notifications token." };
    }
    return undefined;
  }

  /** Checks a pasted token with GitHub, and records that it was checked, unless it is about to be connected. */
  async function check(input: unknown, connecting = false): Promise<GitHubAssistantCheck> {
    const token = typeof input === "string" ? input.trim() : "";
    if (token === "") return { ok: false, status: 400, error: "Paste the token first." };
    if (connectionSecretValueProblem(token) !== undefined) return { ok: false, status: 422, tokenProblem: githubTokenMessage({ problem: "not-a-token" }) };
    const checked = await checkGitHubToken(api, token);
    if (!(connecting && checked.ok)) await report("checked");
    return checked.ok ? { ok: true, ...checked.grant } : { ok: false, status: 422, tokenProblem: githubTokenMessage(checked.refusal) };
  }

  return {
    /** Reports the card's state, e.g. when the factory starts. */
    report: (reason: ConnectionChangeReason) => serially(() => report(reason)),

    /** Checks a token with GitHub and says what it found, keeping nothing. */
    check(input: unknown): Promise<GitHubAssistantCheck> {
      return serially(async () => (await changes.envRefusal()) ?? check(input));
    },

    /** Checks the token again, keeps it and what the check found, and restarts the Assistant with it (its gateway holds it). */
    connect(input: unknown): Promise<GitHubAssistantResult> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        const checked = await check(input, true);
        if (!checked.ok) return checked;
        const { ok: _ok, ...grant } = checked;
        await secrets.write("github-assistant-token", (input as string).trim());
        await secrets.write("github-assistant-grant", JSON.stringify(grant));
        const problem = await changes.restartAssistant();
        await report("connected");
        if (problem !== undefined) return { ok: true, message: `Connected as @${grant.login}, but ${problem}` };
        return { ok: true, message: `Connected as @${grant.login}. The Assistant restarted and searches your GitHub issues and pull requests.` };
      });
    },

    /** Deletes the token and what its check found, and restarts the Assistant without them. GitHub's own copy is the owner's to revoke. */
    disconnect(): Promise<GitHubAssistantResult> {
      return serially(async () => {
        const refusal = await changes.envRefusal();
        if (refusal) return refusal;
        await Promise.all([secrets.delete("github-assistant-token"), secrets.delete("github-assistant-grant"), secrets.delete(GITHUB_NOTIFICATIONS_SECRET)]);
        const problem = await changes.restartAssistant();
        await report("disconnected");
        const message = "Disconnected. The Assistant's GitHub token is deleted; revoke it on GitHub too if you won't use it again.";
        if (problem !== undefined) return { ok: false, status: 500, error: `${message} But ${problem}` };
        return { ok: true, message };
      });
    },

    /**
     * Checks a notifications token with GitHub (a classic token with only the
     * `notifications` scope, of the same account as the GitHub token), keeps
     * it, and restarts the Assistant with it (its gateway holds it).
     */
    connectNotifications(input: unknown): Promise<GitHubAssistantResult> {
      return serially(async () => {
        const refusal = await notificationsRefusal();
        if (refusal) return refusal;
        const token = typeof input === "string" ? input.trim() : "";
        if (token === "") return { ok: false, status: 400, error: "Paste the notifications token first." };
        const refuse = async (message: string): Promise<GitHubAssistantResult> => {
          await report("checked");
          return { ok: false, status: 422, tokenProblem: message };
        };
        if (connectionSecretValueProblem(token) !== undefined) return refuse(githubNotificationsTokenMessage({ problem: "not-a-token" }));
        const checked = await checkGitHubNotificationsToken(api, token);
        if (!checked.ok) return refuse(githubNotificationsTokenMessage(checked.refusal));
        const expected = (await readGrant(secrets)).login;
        if (expected !== undefined && expected.toLowerCase() !== checked.login.toLowerCase()) {
          return refuse(githubNotificationsTokenMessage({ problem: "other-account", login: checked.login, expected }));
        }
        await secrets.write(GITHUB_NOTIFICATIONS_SECRET, token);
        const problem = await changes.restartAssistant();
        await report("changed");
        if (problem !== undefined) return { ok: true, message: `Notifications connected, but ${problem}` };
        return {
          ok: true,
          message: "Notifications connected. The Assistant restarted: your digest lists review requests and mentions, and a review request waiting on you is urgent news.",
        };
      });
    },

    /** Deletes the notifications token alone, and restarts the Assistant without it. GitHub's own copy is the owner's to revoke. */
    disconnectNotifications(): Promise<GitHubAssistantResult> {
      return serially(async () => {
        const refusal = await notificationsRefusal();
        if (refusal) return refusal;
        await secrets.delete(GITHUB_NOTIFICATIONS_SECRET);
        const problem = await changes.restartAssistant();
        await report("changed");
        const message = "Notifications disconnected. The notifications token is deleted; revoke it on GitHub too if you won't use it again.";
        if (problem !== undefined) return { ok: false, status: 500, error: `${message} But ${problem}` };
        return { ok: true, message };
      });
    },
  };
}

export type GitHubAssistantConnection = ReturnType<typeof createGitHubAssistantConnection>;

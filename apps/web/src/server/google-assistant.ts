import { randomBytes } from "node:crypto";
import { GOOGLE_IDENTITY_SCOPES, GOOGLE_READ_ONLY_SCOPES } from "@software-factory/assistant";
import {
  connectionSecretValueProblem,
  GOOGLE_PERMISSIONS_PAGE,
  googleConnectMessage,
  type ConnectionChangeReason,
  type ConnectionSecrets,
  type GoogleConnectOutcome,
} from "@software-factory/foreman";
import { connectionChanges, recordConnection, serialQueue, type ConnectorContext } from "./connection-changes";
import { googleState, type GoogleGrant } from "./connections";
import { fakeGoogleAssistantOn } from "./fake-google-flag";
import { githubLaunchEnv } from "./github-assistant";
import { codeChallenge, verifyIdToken } from "./google-login";
import type { CodeExchange } from "./google-provider";
import { isDesktopRedirectOrigin } from "./loopback";
import { sameSecret } from "./owner-auth";

/**
 * Google for the Assistant (README "Connections"): the owner's own Desktop
 * app OAuth client, an authorization-code flow with PKCE and state back to
 * the factory's loopback callback, and a grant the factory checks before it
 * keeps anything. Only the refresh token and the account address are kept,
 * as connection secrets, and the refresh token reaches only the Assistant's
 * process, which restarts with it (ADR-0004). Nothing here is shared with
 * the factory's own Google sign-in (google-login.ts): its own client, its own
 * attempts, its own cookie.
 */

/** What the factory asks Google for: read-only Gmail, Calendar and Drive, and who the owner is. */
export const GOOGLE_ASSISTANT_SCOPES = [...GOOGLE_READ_ONLY_SCOPES, "openid", "email"] as const;

/** Each read-only scope's product, in GOOGLE_READ_ONLY_SCOPES order. */
const READ_SCOPES: ReadonlyMap<string, string> = new Map(GOOGLE_READ_ONLY_SCOPES.map((scope, index) => [scope, ["Gmail", "Calendar", "Drive"][index]!]));
/** Who the owner is, as Google may name it in a grant. */
const IDENTITY_SCOPES: ReadonlySet<string> = new Set(GOOGLE_IDENTITY_SCOPES);

export const GOOGLE_ASSISTANT_CALLBACK_PATH = "/api/connections/google/callback";
/** The browser's attempt cookie: only an attempt id, which means nothing outside this server's memory. */
export const GOOGLE_ASSISTANT_ATTEMPT_COOKIE = "sf_google_assistant";
export const GOOGLE_ASSISTANT_ATTEMPT_COOKIE_PATH = "/api/connections/google";
/** How long the owner has on Google's consent screen. */
export const GOOGLE_ASSISTANT_ATTEMPT_MS = 10 * 60 * 1000;
/** At most this many attempts wait at once; a new one drops the oldest. */
const MAX_ATTEMPTS = 5;

/** What Google's token endpoint gives for an authorization code. Secrets, all but the scope. */
export interface GoogleTokenGrant {
  readonly refreshToken?: string;
  readonly accessToken?: string;
  /** The scopes granted, space-separated, as Google names them. */
  readonly scope: string;
  readonly idToken?: string;
}

/** Google's endpoints for the Assistant's grant. `FakeGoogle` stands in for them in the tests. */
export interface GoogleAssistantProvider {
  /** Where to send the owner's browser to consent. `origin` is the factory's own, which only the fake needs. */
  authorizationEndpoint(origin: string): string;
  /** Trades the authorization code for tokens, or `undefined` when Google refuses (a reused code, a wrong verifier…). */
  redeemCode(exchange: CodeExchange): Promise<GoogleTokenGrant | undefined>;
  /** Google's published signing key with this key id, for the ID token. */
  signingKey(kid: string): Promise<JsonWebKey | undefined>;
  /** Revokes the grant a token belongs to. `unknown-token` when Google no longer knows it (already revoked or expired). */
  revoke(token: string): Promise<"revoked" | "unknown-token" | "failed">;
}

/** Which scopes Google granted, read-only ones in order, or why the grant is refused. Scope names aren't secrets. */
export function grantedScopes(granted: string): { ok: true; scopes: string[] } | { ok: false; outcome: "extra-scope" | "missing-scope"; scopes: string[] } {
  const scopes = new Set(granted.split(/\s+/).filter((scope) => scope !== ""));
  const beyond = [...scopes].filter((scope) => !READ_SCOPES.has(scope) && !IDENTITY_SCOPES.has(scope));
  if (beyond.length > 0) return { ok: false, outcome: "extra-scope", scopes: beyond.map((scope) => scope.replace(/^https:\/\/www\.googleapis\.com\/auth\//, "")) };
  const missing = [...READ_SCOPES.keys()].filter((scope) => !scopes.has(scope));
  if (missing.length > 0) return { ok: false, outcome: "missing-scope", scopes: missing.map((scope) => READ_SCOPES.get(scope)!) };
  return { ok: true, scopes: [...READ_SCOPES.keys()] };
}

/** The grant's non-secret facts from where they are kept, if they are there and whole. */
export function parseGrant(stored: string | undefined): GoogleGrant | undefined {
  if (stored === undefined) return undefined;
  try {
    const { account, scopes, grantedAt } = JSON.parse(stored) as Record<string, unknown>;
    if (typeof account !== "string" || typeof grantedAt !== "string" || Number.isNaN(Date.parse(grantedAt))) return undefined;
    if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string")) return undefined;
    return { account, scopes, grantedAt };
  } catch {
    return undefined;
  }
}

/** The grant's facts and the Testing setting, as kept beside the Assistant's Google secrets. */
export async function readGoogleFacts(secrets: ConnectionSecrets): Promise<{ grant?: GoogleGrant; testing: boolean }> {
  const [grant, testing] = await Promise.all([secrets.read("google-assistant-grant"), secrets.read("google-assistant-testing")]);
  const parsed = parseGrant(grant);
  return { ...(parsed !== undefined && { grant: parsed }), testing: testing === "true" };
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The env the Assistant and its Assistant gateway are launched from.
 * ASSISTANT_GOOGLE_API_BASE points the gateway at the test-only fake Google;
 * it is dropped unless the factory runs with that fake
 * (FACTORY_FAKE_GOOGLE_ASSISTANT=1), so a stray value in the env file can't
 * send a real token anywhere but Google. The factory has no fake Anthropic,
 * so ASSISTANT_ANTHROPIC_API_BASE is always dropped. The fake GitHub's
 * address is dropped the same way (githubLaunchEnv).
 */
export function assistantLaunchEnv(env: Env): Env {
  const { ASSISTANT_GOOGLE_API_BASE: googleBase, ASSISTANT_ANTHROPIC_API_BASE: _anthropicBase, ...rest } = githubLaunchEnv(env);
  return fakeGoogleAssistantOn(env) && googleBase !== undefined ? { ...rest, ASSISTANT_GOOGLE_API_BASE: googleBase } : rest;
}

export interface GoogleAssistantConnectionOptions extends ConnectorContext {
  readonly provider: GoogleAssistantProvider;
  /** One line per refusal, by reason only: never a code, a token or an address. */
  readonly log: (line: string) => void;
  /** Why the running Assistant says it isn't connected although it has Google access (its Assistant gateway is down), if it said so. */
  readonly assistantConnectorsReason?: () => "gateway-down" | undefined;
}

/** A change from the card: words for the owner, never a secret. */
export type GoogleAssistantResult = { readonly ok: true; readonly message: string } | { readonly ok: false; readonly status: 400 | 409 | 500; readonly error: string };

export type GoogleAssistantStart =
  | { readonly ok: true; readonly url: string; readonly attemptId: string }
  | { readonly ok: false; readonly status: 400 | 409; readonly error: string };

/** What came of Google's callback, as a fixed word (it goes into the page's URL), with the owner's words for it. */
export interface GoogleAssistantFinish {
  readonly outcome: GoogleConnectOutcome;
  /** For `extra-scope`: the scopes beyond reading, by name. */
  readonly extra?: readonly string[];
  readonly message: string;
}

interface Attempt {
  readonly state: string;
  readonly codeVerifier: string;
  readonly nonce: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly expiresAt: number;
}

const random = () => randomBytes(32).toString("base64url");

const GOOGLE_CLIENT_ID = /^[\w.-]+\.apps\.googleusercontent\.com$/;

/**
 * The Google card's server side: save the client, connect (start and
 * callback), and disconnect, one change at a time. It reports the card's
 * state to the Foreman after each change and whenever the Assistant says
 * Google refused its token.
 */
export function createGoogleAssistantConnection(options: GoogleAssistantConnectionOptions) {
  const { foreman, secrets, provider, now, log } = options;
  /** Attempts waiting for Google's callback, by the id in the browser's cookie. In memory only: a restart forgets them. */
  const attempts = new Map<string, Attempt>();
  const serially = serialQueue();
  const changes = connectionChanges(options, "google-assistant", "Google for the Assistant");
  const envRefusal = changes.envRefusal;

  /**
   * Tells the Foreman the card's state as it is now, following what the
   * running Assistant says it reads. `follow` is the factory following the
   * Assistant by itself: recorded only if the card changes, as `refused`
   * when Google refused its token.
   */
  async function report(reason: ConnectionChangeReason | "follow"): Promise<void> {
    const { connections } = await changes.resolved();
    const facts = await readGoogleFacts(secrets);
    const assistantConnectors = foreman.assistantConnectors();
    const assistantConnectorsReason = options.assistantConnectorsReason?.();
    const state = googleState(connections["google-assistant"], {
      ...facts,
      ...(assistantConnectors !== undefined && { assistantConnectors }),
      ...(assistantConnectorsReason !== undefined && { assistantConnectorsReason }),
    });
    if (reason !== "follow") await recordConnection(foreman, state, reason);
    else await recordConnection(foreman, state, assistantConnectors === "refused" ? "refused" : "changed", { onlyIfChanged: true });
  }

  /** Gives the Assistant its values as they are now, restarts it, and reports the card's state. */
  async function apply(reason: ConnectionChangeReason): Promise<string | undefined> {
    const problem = await changes.restartAssistant();
    await report(reason);
    return problem;
  }

  // The Assistant says when Google refuses its token, and again after each restart: the card follows, recording only a change.
  foreman.subscribe((event) => {
    if (event.type !== "AssistantConnectorsReported") return;
    serially(() => report("follow")).catch((error: unknown) => console.error("Couldn't report Google for the Assistant's state", error));
  });

  function refused(reason: string, outcome: GoogleConnectOutcome = "failed"): GoogleAssistantFinish {
    log(`Google for the Assistant refused: ${reason}`);
    return { outcome, message: googleConnectMessage(outcome) };
  }

  /** Revokes a grant the factory won't keep; the owner is told either way. */
  async function revokeQuietly(token: string | undefined): Promise<void> {
    if (token === undefined) return;
    try {
      await provider.revoke(token);
    } catch {
      // Nothing kept it; the message tells the owner where to remove the access.
    }
  }

  return {
    /** Reports the card's state, e.g. when the factory starts. */
    report: (reason: ConnectionChangeReason) => serially(() => report(reason)),

    /**
     * Saves the owner's client ID and secret, and whether its consent screen
     * is in Testing. The ID and secret can be left out to keep the saved ones;
     * they can't change while connected, as the grant belongs to the client.
     */
    saveClient(input: { readonly clientId?: unknown; readonly clientSecret?: unknown; readonly testing?: unknown }): Promise<GoogleAssistantResult> {
      return serially(async () => {
        const refusal = await envRefusal();
        if (refusal) return refusal;
        const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
        const clientId = text(input.clientId);
        const clientSecret = text(input.clientSecret);
        const [storedId, storedSecret, refreshToken] = await Promise.all([
          secrets.read("google-assistant-client-id"),
          secrets.read("google-assistant-client-secret"),
          secrets.read("google-assistant-refresh"),
        ]);
        const changesClient = (clientId !== "" && clientId !== storedId) || (clientSecret !== "" && clientSecret !== storedSecret);
        if (changesClient && refreshToken !== undefined) {
          return { ok: false, status: 409, error: "Disconnect Google first: the Assistant's grant belongs to the saved client." };
        }
        if ((storedId === undefined || storedSecret === undefined || changesClient) && (clientId === "" || clientSecret === "")) {
          return { ok: false, status: 400, error: "Paste the client ID and the client secret." };
        }
        if (clientId !== "" && !GOOGLE_CLIENT_ID.test(clientId)) {
          return { ok: false, status: 400, error: "That isn't a Google OAuth client ID: it ends in .apps.googleusercontent.com." };
        }
        const problem = clientSecret === "" ? undefined : connectionSecretValueProblem(clientSecret);
        if (problem !== undefined) return { ok: false, status: 400, error: problem.replace("A connection secret", "The client secret") };
        if (clientId !== "") await secrets.write("google-assistant-client-id", clientId);
        if (clientSecret !== "") await secrets.write("google-assistant-client-secret", clientSecret);
        if (input.testing === true) await secrets.write("google-assistant-testing", "true");
        else await secrets.delete("google-assistant-testing");
        await report("changed");
        if (!changesClient && storedId !== undefined) {
          return { ok: true, message: input.testing === true ? "Saved: the consent screen is in Testing." : "Saved: the consent screen is in production." };
        }
        return { ok: true, message: "Saved your Google client. Now connect Google." };
      });
    },

    /** Forgets the client, when not connected. */
    forgetClient(): Promise<GoogleAssistantResult> {
      return serially(async () => {
        const refusal = await envRefusal();
        if (refusal) return refusal;
        if ((await secrets.read("google-assistant-refresh")) !== undefined) {
          return { ok: false, status: 409, error: "Disconnect Google first: the Assistant's grant belongs to the saved client." };
        }
        await Promise.all([
          secrets.delete("google-assistant-client-id"),
          secrets.delete("google-assistant-client-secret"),
          secrets.delete("google-assistant-testing"),
        ]);
        await report("changed");
        return { ok: true, message: "Forgot your Google client." };
      });
    },

    /**
     * Starts connecting: a fresh attempt (state, PKCE verifier, nonce), kept
     * here, whose id goes into the browser's cookie, and the address of
     * Google's consent screen. `origin` is the browser's, which must be loopback.
     */
    start(origin: string): Promise<GoogleAssistantStart> {
      return serially(async () => {
        const refusal = await envRefusal();
        if (refusal) return refusal;
        const clientId = await secrets.read("google-assistant-client-id");
        if (clientId === undefined || (await secrets.read("google-assistant-client-secret")) === undefined) {
          return { ok: false, status: 400, error: "Save your Google client's ID and secret first." };
        }
        if (!isDesktopRedirectOrigin(origin)) {
          return {
            ok: false,
            status: 400,
            error: "Connect Google from a browser on the factory's own machine (http://127.0.0.1): Google sends a Desktop app client back only to loopback.",
          };
        }
        const attempt: Attempt = {
          state: random(),
          codeVerifier: random(),
          nonce: random(),
          redirectUri: `${origin}${GOOGLE_ASSISTANT_CALLBACK_PATH}`,
          clientId,
          expiresAt: now().getTime() + GOOGLE_ASSISTANT_ATTEMPT_MS,
        };
        const attemptId = random();
        attempts.set(attemptId, attempt);
        while (attempts.size > MAX_ATTEMPTS) attempts.delete(attempts.keys().next().value!);
        const url = new URL(provider.authorizationEndpoint(origin));
        url.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: attempt.redirectUri,
          response_type: "code",
          scope: GOOGLE_ASSISTANT_SCOPES.join(" "),
          state: attempt.state,
          nonce: attempt.nonce,
          code_challenge: codeChallenge(attempt.codeVerifier),
          code_challenge_method: "S256",
          // A refresh token, every time: Google gives one only on consent.
          access_type: "offline",
          prompt: "consent",
        }).toString();
        return { ok: true, url: url.toString(), attemptId };
      });
    },

    /**
     * Google's callback: checks the attempt (one use, 10 minutes), the state,
     * the code (redeemed with the attempt's PKCE verifier), the ID token, and
     * the granted scopes, then keeps the refresh token and the account and
     * restarts the Assistant with them. Anything wrong keeps nothing, and a
     * grant refused for its scopes is revoked with Google.
     */
    finish(input: { readonly query: URLSearchParams; readonly attemptId: string | undefined }): Promise<GoogleAssistantFinish> {
      return serially(async () => {
        const attempt = input.attemptId === undefined ? undefined : attempts.get(input.attemptId);
        // The attempt is spent, whatever happens.
        if (input.attemptId !== undefined) attempts.delete(input.attemptId);
        if (attempt === undefined) return refused("no-attempt", "expired");
        if (now().getTime() > attempt.expiresAt) return refused("attempt-expired", "expired");
        const state = input.query.get("state");
        if (state === null || !sameSecret(state, attempt.state)) return refused("state-mismatch");
        if (input.query.has("error")) return refused("google-error", input.query.get("error") === "access_denied" ? "denied" : "failed");
        const code = input.query.get("code");
        if (!code) return refused("no-code");
        if ((await envRefusal()) !== undefined) return refused("set-in-env-file");
        const clientSecret = await secrets.read("google-assistant-client-secret");
        if (clientSecret === undefined || (await secrets.read("google-assistant-client-id")) !== attempt.clientId) return refused("client-changed");

        let grant: GoogleTokenGrant | undefined;
        try {
          grant = await provider.redeemCode({ code, codeVerifier: attempt.codeVerifier, redirectUri: attempt.redirectUri, clientId: attempt.clientId, clientSecret });
        } catch {
          grant = undefined;
        }
        if (grant === undefined) return refused("code-exchange-failed");

        const scopes = grantedScopes(grant.scope);
        if (!scopes.ok) {
          await revokeQuietly(grant.refreshToken ?? grant.accessToken);
          log(`Google for the Assistant refused: ${scopes.outcome} (${scopes.scopes.join(", ")})`);
          return {
            outcome: scopes.outcome,
            ...(scopes.outcome === "extra-scope" && { extra: scopes.scopes }),
            message: googleConnectMessage(scopes.outcome, scopes.scopes),
          };
        }
        let identity: Awaited<ReturnType<typeof verifyIdToken>> | undefined;
        try {
          identity =
            grant.idToken === undefined
              ? undefined
              : await verifyIdToken(grant.idToken, { clientId: attempt.clientId, nonce: attempt.nonce, now: now().getTime(), key: (kid) => provider.signingKey(kid) });
        } catch {
          identity = undefined;
        }
        if (identity === undefined || !identity.ok || !identity.emailVerified) {
          await revokeQuietly(grant.refreshToken ?? grant.accessToken);
          return refused(identity === undefined ? "no-id-token" : identity.ok ? "unverified-email" : `token-invalid (${identity.reason})`);
        }
        if (grant.refreshToken === undefined) {
          await revokeQuietly(grant.accessToken);
          return refused("no-refresh-token", "no-refresh-token");
        }

        const kept: GoogleGrant = { account: identity.email, scopes: scopes.scopes, grantedAt: now().toISOString() };
        await secrets.write("google-assistant-refresh", grant.refreshToken);
        // One line of printable text: an address with other characters is kept escaped.
        await secrets.write("google-assistant-grant", JSON.stringify(kept).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`));
        const problem = await apply("connected");
        if (problem !== undefined) return { outcome: "connected", message: `Connected, but ${problem}` };
        return { outcome: "connected", message: googleConnectMessage("connected", [identity.email]) };
      });
    },

    /** Revokes the grant with Google, deletes the token and the grant's facts (keeping the client), and restarts the Assistant without them. */
    disconnect(): Promise<GoogleAssistantResult> {
      return serially(async () => {
        const refusal = await envRefusal();
        if (refusal) return refusal;
        const token = await secrets.read("google-assistant-refresh");
        let revoked: "revoked" | "unknown-token" | "failed" = "unknown-token";
        if (token !== undefined) {
          try {
            revoked = await provider.revoke(token);
          } catch {
            revoked = "failed";
          }
        }
        await Promise.all([secrets.delete("google-assistant-refresh"), secrets.delete("google-assistant-grant")]);
        const problem = await apply("disconnected");
        const message =
          revoked === "failed"
            ? `Disconnected and deleted the token, but Google didn't confirm the revoke. Remove the access at ${GOOGLE_PERMISSIONS_PAGE}.`
            : "Disconnected. Google revoked the Assistant's access, and its token is deleted.";
        if (problem !== undefined) return { ok: false, status: 500, error: `${message} But ${problem}` };
        return { ok: true, message };
      });
    },
  };
}

export type GoogleAssistantConnection = ReturnType<typeof createGoogleAssistantConnection>;

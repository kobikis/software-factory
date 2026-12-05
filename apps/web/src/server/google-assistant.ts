import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  connectionSecretValueProblem,
  errorText,
  googleConnectMessage,
  type ConnectionSecrets,
  type Foreman,
  type GoogleConnectOutcome,
} from "@software-factory/foreman";
import { effectiveEnv, googleState, reportConnections, resolveConnections, type GoogleGrant } from "./connections";
import { codeChallenge, verifyIdToken } from "./google-login";
import type { CodeExchange } from "./google-provider";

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
export const GOOGLE_ASSISTANT_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
  "openid",
  "email",
] as const;

const READ_SCOPES: Readonly<Record<string, string>> = {
  "https://www.googleapis.com/auth/gmail.readonly": "Gmail",
  "https://www.googleapis.com/auth/calendar.readonly": "Calendar",
  "https://www.googleapis.com/auth/drive.readonly": "Drive",
};
/** Who the owner is, as Google may name it in a grant. */
const IDENTITY_SCOPES = new Set(["openid", "email", "https://www.googleapis.com/auth/userinfo.email"]);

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
  const beyond = [...scopes].filter((scope) => READ_SCOPES[scope] === undefined && !IDENTITY_SCOPES.has(scope));
  if (beyond.length > 0) return { ok: false, outcome: "extra-scope", scopes: beyond.map((scope) => scope.replace(/^https:\/\/www\.googleapis\.com\/auth\//, "")) };
  const missing = Object.keys(READ_SCOPES).filter((scope) => !scopes.has(scope));
  if (missing.length > 0) return { ok: false, outcome: "missing-scope", scopes: missing.map((scope) => READ_SCOPES[scope]!) };
  return { ok: true, scopes: Object.keys(READ_SCOPES) };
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
 * The env the Assistant's process is launched from. ASSISTANT_GOOGLE_API_BASE
 * points it at the test-only fake Google; it is dropped unless the factory
 * runs with that fake (FACTORY_FAKE_GOOGLE_ASSISTANT=1), so a stray value in
 * the env file can't send a real token anywhere but Google.
 */
export function assistantLaunchEnv(env: Env): Env {
  if (env.FACTORY_FAKE_GOOGLE_ASSISTANT === "1" || env.ASSISTANT_GOOGLE_API_BASE === undefined) return env;
  const { ASSISTANT_GOOGLE_API_BASE: _, ...rest } = env;
  return rest;
}

export interface GoogleAssistantConnectionOptions {
  readonly foreman: Foreman;
  /** Where the client, the refresh token and the grant's facts are kept: the Keychain in production. */
  readonly secrets: ConnectionSecrets;
  /** The env file's values, which win over the Keychain's. */
  readonly env: () => Env;
  /** Hands the env with connection values filled in to whatever starts processes with it (the Assistant's launcher). */
  readonly setConnectionEnv: (env: Env) => void;
  /** Restarts the Assistant's process with the connection env as it is now, and asks it again what it reads. */
  readonly restartAssistant: () => Promise<void>;
  readonly provider: GoogleAssistantProvider;
  readonly now: () => Date;
  /** One line per refusal, by reason only: never a code, a token or an address. */
  readonly log: (line: string) => void;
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

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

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

  /** Refused while the env file sets Google for the Assistant. */
  async function envRefusal(): Promise<{ ok: false; status: 409; error: string } | undefined> {
    const google = (await resolved()).connections["google-assistant"];
    if (google.source !== "env") return undefined;
    return {
      ok: false,
      status: 409,
      error: `The env file sets Google for the Assistant (${Object.keys(google.values).join(", ")}). Change it there, or remove it to manage it here.`,
    };
  }

  /** Tells the Foreman the card's state as it is now. */
  async function report(): Promise<void> {
    const { connections } = await resolved();
    const facts = await readGoogleFacts(secrets);
    const assistantConnectors = foreman.assistantConnectors();
    await reportConnections(foreman, [
      googleState(connections["google-assistant"], { ...facts, ...(assistantConnectors !== undefined && { assistantConnectors }) }),
    ]);
  }

  /** Gives the Assistant its values as they are now, restarts it, and reports the card's state. */
  async function apply(): Promise<string | undefined> {
    const { env, connections } = await resolved();
    options.setConnectionEnv(effectiveEnv(env, connections));
    let problem: string | undefined;
    try {
      await options.restartAssistant();
    } catch (error) {
      // The Assistant's launcher says why without naming a value.
      problem = `the Assistant couldn't restart: ${errorText(error)}`;
    }
    await report();
    return problem;
  }

  // The Assistant says when Google refuses its token, and again after each restart: the card follows.
  foreman.subscribe((event) => {
    if (event.type !== "AssistantConnectorsReported") return;
    serially(report).catch((error: unknown) => console.error("Couldn't report Google for the Assistant's state", error));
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
    /** Reports the card's state, e.g. when the server starts. */
    report: () => serially(report),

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
        await report();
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
        await report();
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
        if (!isLoopbackOrigin(origin)) {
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
    finish(input: { readonly query: URLSearchParams; readonly attemptId: string | undefined; readonly origin: string }): Promise<GoogleAssistantFinish> {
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
        const problem = await apply();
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
        const problem = await apply();
        const message =
          revoked === "failed"
            ? "Disconnected and deleted the token, but Google didn't confirm the revoke. Remove the access at myaccount.google.com/permissions."
            : "Disconnected. Google revoked the Assistant's access, and its token is deleted.";
        if (problem !== undefined) return { ok: false, status: 500, error: `${message} But ${problem}` };
        return { ok: true, message };
      });
    },
  };
}

export type GoogleAssistantConnection = ReturnType<typeof createGoogleAssistantConnection>;

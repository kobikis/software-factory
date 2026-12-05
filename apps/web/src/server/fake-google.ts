import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { GoogleAssistantProvider, GoogleTokenGrant } from "./google-assistant";
import { codeChallenge, GOOGLE_ISSUERS } from "./google-login";
import type { CodeExchange, GoogleLoginProvider } from "./google-provider";

/**
 * A fake Google, test-only, for the owner's sign-in (FACTORY_FAKE_GOOGLE_LOGIN=1)
 * and for Google for the Assistant (FACTORY_FAKE_GOOGLE_ASSISTANT=1), the
 * way FACTORY_FAKE_SLACK=1 swaps in a fake Slack. Its consent page lives at
 * `/api/fake-google/authorize` on the factory's *other* loopback name
 * (localhost for 127.0.0.1 and back), so the round trip is cross-site as with
 * the real Google. It checks what Google checks (client, redirect URI, scope,
 * PKCE, one use per code) and signs ID tokens with a key of its own.
 *
 * For the Assistant it also stands in for Google's token refresh, revoke and
 * the read-only Gmail, Calendar and Drive APIs (under
 * `/api/fake-google/assistant/…`, which the Assistant's process reaches on
 * loopback), with one client of the owner's own (`FAKE_ASSISTANT_CLIENT`), a
 * small mailbox and calendar, and grants a test can revoke or expire.
 */

/** The only Desktop app client the fake knows for the Assistant: the end-to-end tests type these into the Google card. */
export const FAKE_ASSISTANT_CLIENT = {
  clientId: "fake-assistant-client.apps.googleusercontent.com",
  clientSecret: "fake-assistant-client-secret",
} as const;

/** Scopes the fake knows: the ones the factory asks for, and broader ones a test can grant on top to check the refusal. */
export const FAKE_GOOGLE_EXTRA_SCOPES = ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/drive"] as const;
const FAKE_GOOGLE_KNOWN_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
  "openid",
  "email",
  ...FAKE_GOOGLE_EXTRA_SCOPES,
] as const;

/** What the owner does on the Assistant's fake consent page. */
export interface FakeAssistantConsent {
  readonly email: string;
  readonly emailVerified?: boolean;
  /** Pressed Cancel. */
  readonly deny?: boolean;
  /** Requested scopes the owner unticked. */
  readonly withhold?: readonly string[];
  /** Broader scopes granted on top, as access given to this client before. */
  readonly extraScopes?: readonly string[];
}

interface IssuedAssistantCode {
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly nonce: string;
  readonly account: FakeGoogleAccount;
  readonly scopes: readonly string[];
  /** access_type=offline: only then does Google give a refresh token. */
  readonly offline: boolean;
  used: boolean;
}

interface AssistantGrant {
  readonly account: string;
  readonly scopes: readonly string[];
  state: "live" | "revoked" | "expired";
}

/** The fake's mailbox and calendar, around `at`: an urgent unread mail just before, and a meeting soon after. */
export function fakeAssistantWorld(at: number) {
  const minutes = (count: number) => at + count * 60_000;
  return {
    mail: [
      {
        id: "fake-google-urgent",
        from: "Dana <dana@example.com>",
        subject: "URGENT: the fake Google invoice is overdue",
        snippet: "Please pay the fake invoice today.",
        receivedAt: minutes(-5),
      },
    ],
    events: [{ id: "fake-google-standup", title: "Fake Google standup", start: minutes(20), end: minutes(35) }],
    files: [{ id: "fake-google-plan", name: "Fake Google launch plan", mimeType: "text/plain", modifiedAt: minutes(-60), text: "Launch the fake product on Friday." }],
  };
}

/** Who signs in on the fake consent page, and how the fake may spoil the ID token (to test each refusal). */
export interface FakeGoogleAccount {
  readonly email: string;
  readonly emailVerified: boolean;
  readonly tamper?: FakeGoogleTamper;
}

export const FAKE_GOOGLE_TAMPERS = ["signature", "audience", "issuer", "expired", "nonce"] as const;
export type FakeGoogleTamper = (typeof FAKE_GOOGLE_TAMPERS)[number];

interface IssuedCode {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly nonce: string;
  readonly account: FakeGoogleAccount;
  used: boolean;
}

const KID = "fake-google-key-1";

function rsaKeyPair(): { privateKey: KeyObject; publicKey: KeyObject } {
  return generateKeyPairSync("rsa", { modulusLength: 2048 });
}

export class FakeGoogle implements GoogleLoginProvider, GoogleAssistantProvider {
  /** The owner-login client, when the fake serves the sign-in (FACTORY_FAKE_GOOGLE_LOGIN=1). */
  readonly #clientId: string | undefined;
  readonly #clientSecret: string | undefined;
  readonly #now: () => number;
  readonly #key = rsaKeyPair();
  /** Signs "bad signature" tokens: not Google's key, under Google's key id. */
  readonly #impostor = rsaKeyPair();
  readonly #codes = new Map<string, IssuedCode>();
  readonly #idTokens: string[] = [];
  readonly #assistantCodes = new Map<string, IssuedAssistantCode>();
  /** The Assistant's grants, by refresh token. */
  readonly #grants = new Map<string, AssistantGrant>();
  /** Access tokens, each with the refresh token of the grant it belongs to. */
  readonly #accessTokens = new Map<string, string>();
  /** When the fake was made: its mailbox and calendar sit around this time. */
  readonly #born: number;

  constructor(options: { clientId?: string; clientSecret?: string; now?: () => number } = {}) {
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#now = options.now ?? Date.now;
    this.#born = this.#now();
  }

  /** The consent page, on the factory's other loopback name so that coming back is a cross-site navigation, as with Google. */
  authorizationEndpoint(origin: string): string {
    const url = new URL("/api/fake-google/authorize", origin);
    if (url.hostname === "127.0.0.1") url.hostname = "localhost";
    else if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    return `${url.origin}${url.pathname}`;
  }

  /** What Google would refuse about this authorization request, if anything. */
  requestError(params: URLSearchParams): string | undefined {
    if (this.#clientId === undefined || params.get("client_id") !== this.#clientId) return "Unknown client_id.";
    if (!/^https?:\/\/[^/]+\/api\/auth\/google\/callback$/.test(params.get("redirect_uri") ?? "")) return "redirect_uri is not a registered redirect URI.";
    if (params.get("response_type") !== "code") return "response_type must be code.";
    if (params.get("scope") !== "openid email") return "The factory may ask for scope openid email only.";
    if (params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")) return "PKCE with S256 is required.";
    if (!params.get("state")) return "state is required.";
    return undefined;
  }

  /** The owner chose an account on the consent page: where Google would send the browser next, or why it refuses the request. */
  authorize(params: URLSearchParams, account: FakeGoogleAccount): { redirect: string } | { error: string } {
    const error = this.requestError(params);
    if (error !== undefined) return { error };
    const redirectUri = params.get("redirect_uri")!;
    const state = params.get("state")!;
    const code = randomBytes(24).toString("base64url");
    this.#codes.set(code, {
      clientId: this.#clientId!,
      redirectUri,
      codeChallenge: params.get("code_challenge")!,
      nonce: params.get("nonce") ?? "",
      account,
      used: false,
    });
    const back = new URL(redirectUri);
    back.search = new URLSearchParams({ code, state }).toString();
    return { redirect: back.toString() };
  }

  async exchangeCode(exchange: CodeExchange): Promise<string | undefined> {
    const issued = this.#codes.get(exchange.code);
    if (issued === undefined || issued.used) return undefined;
    // Google spends a code on its first exchange, right or wrong.
    issued.used = true;
    if (exchange.clientId !== issued.clientId || exchange.clientSecret !== this.#clientSecret) return undefined;
    if (exchange.redirectUri !== issued.redirectUri) return undefined;
    if (codeChallenge(exchange.codeVerifier) !== issued.codeChallenge) return undefined;
    const idToken = this.#idToken(issued);
    this.#idTokens.push(idToken);
    return idToken;
  }

  async signingKey(kid: string): Promise<JsonWebKey | undefined> {
    if (kid !== KID) return undefined;
    const jwk: JsonWebKey & { kid: string } = { ...this.#key.publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
    return jwk;
  }

  /** Every ID token the fake has issued, so tests can check none of them leaks. */
  issuedIdTokens(): readonly string[] {
    return [...this.#idTokens];
  }

  // ---- The Assistant's Google (README "Connections"): its consent, token refresh, revoke and read-only APIs. ----

  /** Whether this authorization request is for the Assistant's client (the owner's own Desktop app client), not the login's. */
  isAssistantRequest(params: URLSearchParams): boolean {
    return params.get("client_id") === FAKE_ASSISTANT_CLIENT.clientId;
  }

  /** What Google would refuse about the Assistant's authorization request, if anything. */
  assistantRequestError(params: URLSearchParams): string | undefined {
    if (!this.isAssistantRequest(params)) return "Unknown client_id.";
    // A Desktop app client may come back to any port on loopback, and nowhere else.
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\/api\/connections\/google\/callback$/.test(params.get("redirect_uri") ?? "")) {
      return "redirect_uri must be a loopback address for a Desktop app client.";
    }
    if (params.get("response_type") !== "code") return "response_type must be code.";
    const asked = (params.get("scope") ?? "").split(" ").filter((scope) => scope !== "");
    if (asked.length === 0 || asked.some((scope) => !(FAKE_GOOGLE_KNOWN_SCOPES as readonly string[]).includes(scope))) return "Some requested scopes are invalid.";
    if (params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")) return "PKCE with S256 is required.";
    if (!params.get("state")) return "state is required.";
    return undefined;
  }

  /**
   * The owner chose an account on the Assistant's consent page and ticked
   * (or unticked) the scopes: where Google would send the browser next. It
   * grants what was asked and ticked, plus any `extraScopes`, which stand for
   * access granted to this client before (Google returns those too).
   */
  authorizeAssistant(params: URLSearchParams, consent: FakeAssistantConsent): { redirect: string } | { error: string } {
    const error = this.assistantRequestError(params);
    if (error !== undefined) return { error };
    const back = new URL(params.get("redirect_uri")!);
    if (consent.deny) {
      back.search = new URLSearchParams({ error: "access_denied", state: params.get("state")! }).toString();
      return { redirect: back.toString() };
    }
    const asked = params.get("scope")!.split(" ");
    const withheld = new Set(consent.withhold ?? []);
    const scopes = [...asked.filter((scope) => !withheld.has(scope)), ...(consent.extraScopes ?? [])].map((scope) =>
      scope === "email" ? "https://www.googleapis.com/auth/userinfo.email" : scope,
    );
    const code = randomBytes(24).toString("base64url");
    this.#assistantCodes.set(code, {
      redirectUri: back.toString(),
      codeChallenge: params.get("code_challenge")!,
      nonce: params.get("nonce") ?? "",
      account: { email: consent.email, emailVerified: consent.emailVerified ?? true },
      scopes: [...new Set(scopes)],
      offline: params.get("access_type") === "offline",
      used: false,
    });
    back.search = new URLSearchParams({ code, state: params.get("state")! }).toString();
    return { redirect: back.toString() };
  }

  /** The token endpoint for an authorization code: a refresh token (with access_type=offline), an access token and an ID token. */
  async redeemCode(exchange: CodeExchange): Promise<GoogleTokenGrant | undefined> {
    const issued = this.#assistantCodes.get(exchange.code);
    if (issued === undefined || issued.used) return undefined;
    issued.used = true;
    if (exchange.clientId !== FAKE_ASSISTANT_CLIENT.clientId || exchange.clientSecret !== FAKE_ASSISTANT_CLIENT.clientSecret) return undefined;
    if (exchange.redirectUri !== issued.redirectUri) return undefined;
    if (codeChallenge(exchange.codeVerifier) !== issued.codeChallenge) return undefined;
    const refreshToken = `1//fake-refresh-${randomBytes(24).toString("base64url")}`;
    this.#grants.set(refreshToken, { account: issued.account.email, scopes: issued.scopes, state: "live" });
    const idToken = this.#idToken({ clientId: FAKE_ASSISTANT_CLIENT.clientId, redirectUri: issued.redirectUri, codeChallenge: "", nonce: issued.nonce, account: issued.account, used: true });
    this.#idTokens.push(idToken);
    return {
      ...(issued.offline && { refreshToken }),
      accessToken: this.#newAccessToken(refreshToken),
      scope: issued.scopes.join(" "),
      idToken,
    };
  }

  /** The token endpoint for a refresh: Google's answer, as status and JSON body. */
  refreshAccessToken(form: URLSearchParams): { status: number; body: Record<string, unknown> } {
    if (form.get("client_id") !== FAKE_ASSISTANT_CLIENT.clientId || form.get("client_secret") !== FAKE_ASSISTANT_CLIENT.clientSecret) {
      return { status: 401, body: { error: "invalid_client", error_description: "The OAuth client was not found." } };
    }
    const refreshToken = form.get("refresh_token") ?? "";
    const grant = this.#grants.get(refreshToken);
    if (form.get("grant_type") !== "refresh_token" || grant === undefined || grant.state !== "live") {
      return { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
    }
    return { status: 200, body: { access_token: this.#newAccessToken(refreshToken), expires_in: 3599, scope: grant.scopes.join(" "), token_type: "Bearer" } };
  }

  /** The revoke endpoint: a refresh or access token ends its grant. */
  async revoke(token: string): Promise<"revoked" | "unknown-token" | "failed"> {
    const refreshToken = this.#grants.has(token) ? token : this.#accessTokens.get(token);
    const grant = refreshToken === undefined ? undefined : this.#grants.get(refreshToken);
    if (grant === undefined || grant.state !== "live") return "unknown-token";
    grant.state = "revoked";
    return "revoked";
  }

  /** The Gmail, Calendar and Drive APIs, read-only, for a GET to `path` (under the API base) with this bearer token: JSON, or a file's text. */
  readApi(path: string, query: URLSearchParams, authorization: string | null): { status: number; body: unknown } | { status: number; text: string } {
    const refreshToken = this.#accessTokens.get(/^Bearer (.+)$/.exec(authorization ?? "")?.[1] ?? "");
    const grant = refreshToken === undefined ? undefined : this.#grants.get(refreshToken);
    if (grant === undefined || grant.state !== "live") return { status: 401, body: { error: { code: 401, message: "Invalid Credentials" } } };
    const allows = (scope: string) => grant.scopes.includes(`https://www.googleapis.com/auth/${scope}`);
    const world = fakeAssistantWorld(this.#born);
    if (path === "gmail/v1/users/me/messages" && allows("gmail.readonly")) return { status: 200, body: { messages: world.mail.map(({ id }) => ({ id })) } };
    const message = /^gmail\/v1\/users\/me\/messages\/([\w-]+)$/.exec(path);
    if (message && allows("gmail.readonly")) {
      const found = world.mail.find((candidate) => candidate.id === message[1]);
      if (found === undefined) return { status: 404, body: {} };
      return {
        status: 200,
        body: {
          id: found.id,
          snippet: found.snippet,
          internalDate: String(found.receivedAt),
          labelIds: ["INBOX", "UNREAD", "IMPORTANT"],
          payload: { headers: [{ name: "From", value: found.from }, { name: "Subject", value: found.subject }] },
        },
      };
    }
    if (path === "calendar/v3/calendars/primary/events" && allows("calendar.readonly")) {
      const from = Date.parse(query.get("timeMin") ?? "");
      const to = Date.parse(query.get("timeMax") ?? "");
      const items = world.events
        .filter((event) => event.start < to && event.end > from)
        .map((event) => ({ id: event.id, status: "confirmed", summary: event.title, start: { dateTime: new Date(event.start).toISOString() }, end: { dateTime: new Date(event.end).toISOString() } }));
      return { status: 200, body: { items } };
    }
    if (path === "drive/v3/files" && allows("drive.readonly")) {
      const words = /fullText contains '([^']*)'/.exec(query.get("q") ?? "")?.[1]?.toLowerCase().split(/\s+/) ?? [];
      const files = world.files
        .filter((file) => words.every((word) => `${file.name} ${file.text}`.toLowerCase().includes(word)))
        .map((file) => ({ id: file.id, name: file.name, mimeType: file.mimeType, modifiedTime: new Date(file.modifiedAt).toISOString() }));
      return { status: 200, body: { files } };
    }
    const file = /^drive\/v3\/files\/([\w-]+)$/.exec(path);
    if (file && allows("drive.readonly")) {
      const found = world.files.find((candidate) => candidate.id === file[1]);
      if (found === undefined) return { status: 404, body: {} };
      return query.get("alt") === "media" ? { status: 200, text: found.text } : { status: 200, body: { mimeType: found.mimeType } };
    }
    return { status: 403, body: { error: { code: 403, message: "Request had insufficient authentication scopes." } } };
  }

  /** The Assistant's grants, as Google's "Third-party access" page would list them: whose, and whether they still work. Never a token. */
  assistantGrants(): { account: string; state: AssistantGrant["state"] }[] {
    return [...this.#grants.values()].map(({ account, state }) => ({ account, state }));
  }

  /** Ends every live grant as the owner revoking access at Google would, or as Google does 7 days into Testing. */
  spoilAssistantGrants(how: "revoked" | "expired"): number {
    let spoiled = 0;
    for (const grant of this.#grants.values()) {
      if (grant.state !== "live") continue;
      grant.state = how;
      spoiled++;
    }
    return spoiled;
  }

  /** Every refresh and access token the fake gave the Assistant's client, so tests can check none of them leaks. */
  issuedAssistantTokens(): readonly string[] {
    return [...this.#grants.keys(), ...this.#accessTokens.keys()];
  }

  #newAccessToken(refreshToken: string): string {
    const token = `ya29.fake-${randomBytes(24).toString("base64url")}`;
    this.#accessTokens.set(token, refreshToken);
    return token;
  }

  #idToken(issued: IssuedCode): string {
    const { account } = issued;
    const seconds = Math.floor(this.#now() / 1000);
    const claims = {
      iss: account.tamper === "issuer" ? "https://accounts.example.com" : GOOGLE_ISSUERS[0],
      aud: account.tamper === "audience" ? "someone-elses-client.apps.googleusercontent.com" : issued.clientId,
      azp: account.tamper === "audience" ? "someone-elses-client.apps.googleusercontent.com" : issued.clientId,
      sub: `fake-${Buffer.from(account.email.toLowerCase()).toString("hex").slice(0, 20)}`,
      email: account.email,
      email_verified: account.emailVerified,
      nonce: account.tamper === "nonce" ? randomBytes(32).toString("base64url") : issued.nonce,
      iat: account.tamper === "expired" ? seconds - 2 * 3600 : seconds,
      exp: account.tamper === "expired" ? seconds - 3600 : seconds + 3600,
    };
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const input = `${encode({ alg: "RS256", kid: KID, typ: "JWT" })}.${encode(claims)}`;
    const key = account.tamper === "signature" ? this.#impostor.privateKey : this.#key.privateKey;
    return `${input}.${sign("RSA-SHA256", Buffer.from(input), key).toString("base64url")}`;
  }
}

// One fake per server process, shared by its routes (like the Foreman, on globalThis).
const holder = globalThis as typeof globalThis & { __softwareFactoryFakeGoogle?: FakeGoogle };

/**
 * The server's fake Google, made on first use: with the login client when the
 * sign-in uses it (FACTORY_FAKE_GOOGLE_LOGIN=1 configures that client, so it
 * comes from the env and is the same on every call).
 */
export function getFakeGoogle(client?: { clientId: string; clientSecret: string }): FakeGoogle {
  holder.__softwareFactoryFakeGoogle ??= new FakeGoogle(client ?? fakeLoginClient());
  return holder.__softwareFactoryFakeGoogle;
}

/** The login client the env configures for the fake sign-in, if any. */
function fakeLoginClient(): { clientId?: string; clientSecret?: string } {
  if (process.env.FACTORY_FAKE_GOOGLE_LOGIN !== "1") return {};
  const clientId = process.env.GOOGLE_LOGIN_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_LOGIN_CLIENT_SECRET?.trim();
  return { ...(clientId && { clientId }), ...(clientSecret && { clientSecret }) };
}

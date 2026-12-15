import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { codeChallenge, GOOGLE_ISSUERS } from "./google-login";
import type { CodeExchange, GoogleLoginProvider } from "./google-provider";

/**
 * A fake Google, test-only, for the owner's sign-in (FACTORY_FAKE_GOOGLE_LOGIN=1),
 * the way FACTORY_FAKE_SLACK=1 swaps in a fake Slack. Its consent page lives at
 * `/api/fake-google/authorize` on the factory's *other* loopback name
 * (localhost for 127.0.0.1 and back), so the round trip is cross-site as with
 * the real Google. It checks what Google checks (client, redirect URI, scope,
 * PKCE, one use per code) and signs ID tokens with a key of its own.
 *
 * The Assistant reaches Google only through MCP connections (spec #225), so
 * the fake has nothing of the Assistant's: MCP servers have fakes of their
 * own (FACTORY_FAKE_MCP=1).
 */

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

export class FakeGoogle implements GoogleLoginProvider {
  /** The owner-login client, when the fake serves the sign-in (FACTORY_FAKE_GOOGLE_LOGIN=1). */
  readonly #clientId: string | undefined;
  readonly #clientSecret: string | undefined;
  readonly #now: () => number;
  readonly #key = rsaKeyPair();
  /** Signs "bad signature" tokens: not Google's key, under Google's key id. */
  readonly #impostor = rsaKeyPair();
  readonly #codes = new Map<string, IssuedCode>();
  readonly #idTokens: string[] = [];

  constructor(options: { clientId?: string; clientSecret?: string; now?: () => number } = {}) {
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#now = options.now ?? Date.now;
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

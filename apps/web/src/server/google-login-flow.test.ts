import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeGoogle, type FakeGoogleAccount } from "./fake-google";
import { finishGoogleLogin, GOOGLE_LOGIN_COOKIE, startGoogleLogin, type GoogleLoginContext } from "./google-login-flow";
import { ownerSessionValue } from "@software-factory/foreman/owner-session";
import { OWNER_SESSION_COOKIE } from "./owner-auth";

// The sign-in flow end to end, on the in-process fake Google the e2e tests use:
// start → Google's consent → callback. Each refusal is a callback that must
// not set the owner's session.

const TOKEN = "t".repeat(64);
const ORIGIN = "http://127.0.0.1:3000";
const NOW = Date.parse("2026-12-04T12:00:00Z");
const ENV = {
  FACTORY_OWNER_TOKEN: TOKEN,
  GOOGLE_LOGIN_CLIENT_ID: "client-1.apps.googleusercontent.com",
  GOOGLE_LOGIN_CLIENT_SECRET: "secret-1",
  FACTORY_ALLOWED_EMAILS: "Owner@Example.com, second@example.org",
};
const OWNER: FakeGoogleAccount = { email: "owner@example.com", emailVerified: true };

let google: FakeGoogle;
let logs: string[];
let now: number;

function context(env: Record<string, string | undefined> = ENV): GoogleLoginContext {
  return { env, provider: google, now: () => now, log: (line) => logs.push(line) };
}

beforeEach(() => {
  google = new FakeGoogle({ clientId: ENV.GOOGLE_LOGIN_CLIENT_ID, clientSecret: ENV.GOOGLE_LOGIN_CLIENT_SECRET, now: () => now });
  logs = [];
  now = NOW;
});

function get(path: string, cookie?: string): Request {
  return new Request(new URL(path, ORIGIN), { headers: { host: "127.0.0.1:3000", ...(cookie !== undefined && { cookie }) } });
}

/** The `name=value` of a cookie the response sets. */
function setCookie(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((line) => line.startsWith(`${name}=`));
}

function cookieValue(response: Response, name: string): string | undefined {
  return setCookie(response, name)?.split(";")[0]?.slice(name.length + 1);
}

async function start(next = "/settings", env = ENV) {
  const response = startGoogleLogin(get(`/api/auth/google/start?${new URLSearchParams({ next })}`), context(env));
  const location = new URL(response.headers.get("location")!);
  return { response, location, params: location.searchParams, attempt: cookieValue(response, GOOGLE_LOGIN_COOKIE)! };
}

/** Google's consent screen: the account signs in and Google redirects back with a code. */
function consent(params: URLSearchParams, account: FakeGoogleAccount = OWNER): URL {
  const result = google.authorize(params, account);
  if ("error" in result) throw new Error(result.error);
  return new URL(result.redirect);
}

async function callback(back: URL, attempt: string | undefined, env = ENV) {
  const response = await finishGoogleLogin(get(`${back.pathname}${back.search}`, attempt === undefined ? undefined : `${GOOGLE_LOGIN_COOKIE}=${attempt}`), context(env));
  return { response, session: cookieValue(response, OWNER_SESSION_COOKIE), body: await response.text() };
}

function loginError(response: Response): string | null {
  const location = response.headers.get("location");
  if (location === null) return null;
  const url = new URL(location);
  expect(url.pathname).toBe("/login");
  return url.searchParams.get("error");
}

async function expectRefused(result: { response: Response; session: string | undefined }, error = "google") {
  expect(result.response.status).toBe(303);
  expect(loginError(result.response)).toBe(error);
  expect(result.session ?? "").toBe("");
}

describe("starting a Google sign-in", () => {
  it("sends the owner to Google asking only for openid email, with a fresh state, a PKCE S256 challenge and a nonce", async () => {
    const { response, location, params, attempt } = await start();
    expect(response.status).toBe(303);
    expect(`${location.origin}${location.pathname}`).toBe(google.authorizationEndpoint(ORIGIN));
    expect(params.get("client_id")).toBe(ENV.GOOGLE_LOGIN_CLIENT_ID);
    expect(params.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/google/callback`);
    expect(params.get("response_type")).toBe("code");
    expect(params.get("scope")).toBe("openid email");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("access_type")).toBeNull();
    for (const name of ["state", "nonce", "code_challenge"]) expect(params.get(name)!.length).toBeGreaterThanOrEqual(43);
    expect(attempt).toBeTruthy();

    const again = await start();
    expect(again.params.get("state")).not.toBe(params.get("state"));
    expect(again.params.get("nonce")).not.toBe(params.get("nonce"));
    expect(again.params.get("code_challenge")).not.toBe(params.get("code_challenge"));
  });

  it("keeps the attempt in a short-lived, HttpOnly, SameSite=Lax cookie that holds no secret in the clear", async () => {
    const { response, params } = await start();
    const line = setCookie(response, GOOGLE_LOGIN_COOKIE)!;
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).toMatch(/Max-Age=600/i);
    expect(line).toContain(`Path=/api/auth/google`);
    expect(line).not.toContain(params.get("state")!);
  });

  it("uses FACTORY_UI_URL for the redirect URI, first moving the owner onto it so the cookie lands there", async () => {
    const env = { ...ENV, FACTORY_UI_URL: "https://factory.tail1234.ts.net" };
    const moved = startGoogleLogin(get("/api/auth/google/start?next=%2Finbox"), context(env));
    expect(moved.status).toBe(303);
    expect(moved.headers.get("location")).toBe("https://factory.tail1234.ts.net/api/auth/google/start?next=%2Finbox");
    expect(setCookie(moved, GOOGLE_LOGIN_COOKIE)).toBeUndefined();

    const there = startGoogleLogin(
      new Request("http://127.0.0.1:3000/api/auth/google/start?next=%2Finbox", {
        headers: { host: "factory.tail1234.ts.net", "x-forwarded-proto": "https" },
      }),
      context(env),
    );
    const params = new URL(there.headers.get("location")!).searchParams;
    expect(params.get("redirect_uri")).toBe("https://factory.tail1234.ts.net/api/auth/google/callback");
    expect(setCookie(there, GOOGLE_LOGIN_COOKIE)).toMatch(/Secure/i);
  });

  it("goes back to the login page when Google sign-in is off", async () => {
    for (const env of [{ ...ENV, FACTORY_ALLOWED_EMAILS: "" }, { ...ENV, GOOGLE_LOGIN_CLIENT_ID: undefined }]) {
      const response = startGoogleLogin(get("/api/auth/google/start"), context(env));
      expect(new URL(response.headers.get("location")!).pathname).toBe("/login");
      expect(setCookie(response, GOOGLE_LOGIN_COOKIE)).toBeUndefined();
    }
  });
});

describe("Google's callback", () => {
  it("signs an allowed, verified address in with the token login's own session, and returns to the page asked for", async () => {
    const { params, attempt } = await start("/inbox?item=i-1");
    const { response, session, body } = await callback(consent(params), attempt);
    expect(response.status).toBe(200);
    expect(session).toBe(ownerSessionValue(TOKEN));
    const line = setCookie(response, OWNER_SESSION_COOKIE)!;
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Strict/i);
    // A page that moves on by itself: a redirect would carry Google's cross-site navigation, and the SameSite=Strict session with it.
    expect(body).toContain(`content="0;url=/inbox?item=i-1"`);
    // The attempt is used up.
    expect(setCookie(response, GOOGLE_LOGIN_COOKIE)).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(logs).toEqual([]);
  });

  it("matches the allow-list case-insensitively", async () => {
    const { params, attempt } = await start();
    expect((await callback(consent(params, { email: "OWNER@example.COM", emailVerified: true }), attempt)).session).toBe(ownerSessionValue(TOKEN));
  });

  it("refuses an account that isn't on the list, with the neutral message and no session", async () => {
    const { params, attempt } = await start();
    await expectRefused(await callback(consent(params, { email: "stranger@example.com", emailVerified: true }), attempt), "google-account");
    expect(logs).toEqual(["Google sign-in refused: not-allowed"]);
  });

  it("refuses an address Google hasn't verified, with the same message", async () => {
    const { params, attempt } = await start();
    await expectRefused(await callback(consent(params, { email: "owner@example.com", emailVerified: false }), attempt), "google-account");
    expect(logs).toEqual(["Google sign-in refused: unverified-email"]);
  });

  it("refuses a wrong state", async () => {
    const { params, attempt } = await start();
    const back = consent(params);
    back.searchParams.set("state", "x".repeat(43));
    await expectRefused(await callback(back, attempt));
    expect(logs).toEqual(["Google sign-in refused: state-mismatch"]);
  });

  it("refuses a missing state", async () => {
    const { params, attempt } = await start();
    const back = consent(params);
    back.searchParams.delete("state");
    await expectRefused(await callback(back, attempt));
    expect(logs).toEqual(["Google sign-in refused: state-mismatch"]);
  });

  it("refuses a callback without this browser's attempt cookie: login CSRF with someone else's code", async () => {
    const { params } = await start();
    await expectRefused(await callback(consent(params), undefined));
    expect(logs).toEqual(["Google sign-in refused: no-attempt"]);
  });

  it("refuses another sign-in's attempt cookie", async () => {
    const first = await start();
    const second = await start();
    await expectRefused(await callback(consent(first.params), second.attempt));
    expect(logs).toEqual(["Google sign-in refused: state-mismatch"]);
  });

  it("refuses an attempt cookie that was tampered with", async () => {
    const { params, attempt } = await start();
    const [payload, mac] = attempt.split(".");
    const forged = `${payload!.slice(0, -2)}AA.${mac}`;
    await expectRefused(await callback(consent(params), forged));
    expect(logs).toEqual(["Google sign-in refused: no-attempt"]);
  });

  it("refuses an attempt older than 10 minutes", async () => {
    const { params, attempt } = await start();
    const back = consent(params);
    now += 10 * 60 * 1000 + 1;
    await expectRefused(await callback(back, attempt));
    expect(logs).toEqual(["Google sign-in refused: attempt-expired"]);
  });

  it("refuses a code used twice", async () => {
    const { params, attempt } = await start();
    const back = consent(params);
    expect((await callback(back, attempt)).session).toBe(ownerSessionValue(TOKEN));
    await expectRefused(await callback(back, attempt));
    expect(logs).toEqual(["Google sign-in refused: code-exchange-failed"]);
  });

  it("refuses a callback with Google's error instead of a code (the owner cancelled)", async () => {
    const { params, attempt } = await start();
    const back = new URL(`${ORIGIN}/api/auth/google/callback?${new URLSearchParams({ error: "access_denied", state: params.get("state")! })}`);
    await expectRefused(await callback(back, attempt));
    expect(logs).toEqual(["Google sign-in refused: google-error"]);
  });

  for (const [tamper, reason] of [
    ["signature", "bad-signature"],
    ["audience", "wrong-audience"],
    ["issuer", "wrong-issuer"],
    ["expired", "expired"],
    ["nonce", "wrong-nonce"],
  ] as const) {
    it(`refuses an ID token with ${reason === "bad-signature" ? "a bad signature" : `the ${reason.replace(/-/g, " ")}`}`, async () => {
      const { params, attempt } = await start();
      await expectRefused(await callback(consent(params, { ...OWNER, tamper }), attempt));
      expect(logs).toEqual([`Google sign-in refused: token-invalid (${reason})`]);
    });
  }

  it("sends the owner home rather than to another site, whatever the return path says", async () => {
    for (const next of ["https://evil.example.com/", "//evil.example.com", "/\\evil.example.com", "/\t/evil.example.com"]) {
      const { params, attempt } = await start(next);
      const { body, session } = await callback(consent(params), attempt);
      expect(session).toBe(ownerSessionValue(TOKEN));
      expect(body).toContain(`content="0;url=/"`);
      expect(body).not.toContain("evil");
    }
  });

  it("refuses everything once Google sign-in is turned off", async () => {
    const { params, attempt } = await start();
    await expectRefused(await callback(consent(params), attempt, { ...ENV, FACTORY_ALLOWED_EMAILS: "" }));
    expect(logs).toEqual(["Google sign-in refused: not-configured"]);
  });

  it("never logs the address, the code or a token", async () => {
    const stranger = "stranger@example.com";
    const cases: Array<{ account: FakeGoogleAccount; edit?: (back: URL) => void; attempt?: "none" }> = [
      { account: { email: stranger, emailVerified: true } },
      { account: { email: stranger, emailVerified: false } },
      { account: { ...OWNER, tamper: "signature" } },
      { account: OWNER, edit: (back) => back.searchParams.set("state", "nope") },
      { account: OWNER, attempt: "none" },
    ];
    const secrets: string[] = [];
    for (const { account, edit, attempt: which } of cases) {
      const { params, attempt } = await start();
      const back = consent(params, account);
      secrets.push(back.searchParams.get("code")!, attempt, params.get("state")!, params.get("nonce")!);
      edit?.(back);
      await callback(back, which === "none" ? undefined : attempt);
    }
    // Google's ID tokens for these codes, too: the fake records each one it signed.
    secrets.push(...google.issuedIdTokens());
    expect(logs).toHaveLength(cases.length);
    for (const line of logs) {
      expect(line).not.toMatch(/@/);
      expect(line.toLowerCase()).not.toContain("stranger");
      for (const secret of secrets) expect(line).not.toContain(secret);
    }
  });
});

describe("the fake Google", () => {
  it("refuses an authorization request that asks for more than openid email, or without PKCE S256", async () => {
    const { params } = await start();
    const wider = new URLSearchParams(params);
    wider.set("scope", "openid email profile");
    expect(google.authorize(wider, OWNER)).toEqual({ error: expect.stringContaining("scope") });
    const plain = new URLSearchParams(params);
    plain.set("code_challenge_method", "plain");
    expect(google.authorize(plain, OWNER)).toEqual({ error: expect.stringContaining("S256") });
  });

  it("checks the PKCE verifier as Google does", async () => {
    const verifier = "v".repeat(43);
    const params = new URLSearchParams({
      client_id: ENV.GOOGLE_LOGIN_CLIENT_ID,
      redirect_uri: `${ORIGIN}/api/auth/google/callback`,
      response_type: "code",
      scope: "openid email",
      state: "s",
      nonce: "n",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const code = () => new URL((google.authorize(params, OWNER) as { redirect: string }).redirect).searchParams.get("code")!;
    const exchange = { redirectUri: `${ORIGIN}/api/auth/google/callback`, clientId: ENV.GOOGLE_LOGIN_CLIENT_ID, clientSecret: ENV.GOOGLE_LOGIN_CLIENT_SECRET };
    expect(await google.exchangeCode({ ...exchange, code: code(), codeVerifier: "w".repeat(43) })).toBeUndefined();
    expect(await google.exchangeCode({ ...exchange, code: code(), clientSecret: "not-the-secret", codeVerifier: verifier })).toBeUndefined();
    expect(await google.exchangeCode({ ...exchange, code: code(), redirectUri: "http://localhost:3000/api/auth/google/callback", codeVerifier: verifier })).toBeUndefined();
    expect(await google.exchangeCode({ ...exchange, code: code(), codeVerifier: verifier })).toEqual(expect.any(String));
    expect(await google.exchangeCode({ ...exchange, code: "made-up", codeVerifier: verifier })).toBeUndefined();
  });
});

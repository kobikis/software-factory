import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { googleLoginConfig, isAllowedEmail, verifyIdToken } from "./google-login";

const CLIENT = { GOOGLE_LOGIN_CLIENT_ID: "client-1.apps.googleusercontent.com", GOOGLE_LOGIN_CLIENT_SECRET: "secret-1" };

describe("googleLoginConfig: whether Google sign-in is on", () => {
  it("is on with a client and an allow-list", () => {
    const config = googleLoginConfig({ ...CLIENT, FACTORY_ALLOWED_EMAILS: "owner@example.com" });
    expect(config).toMatchObject({ clientId: "client-1.apps.googleusercontent.com", clientSecret: "secret-1", fake: false });
  });

  it("is off without an allow-list, even with a client", () => {
    expect(googleLoginConfig(CLIENT)).toBeUndefined();
    expect(googleLoginConfig({ ...CLIENT, FACTORY_ALLOWED_EMAILS: "" })).toBeUndefined();
    expect(googleLoginConfig({ ...CLIENT, FACTORY_ALLOWED_EMAILS: " , ,, " })).toBeUndefined();
  });

  it("is off without the client's id or secret", () => {
    expect(googleLoginConfig({ FACTORY_ALLOWED_EMAILS: "owner@example.com" })).toBeUndefined();
    expect(googleLoginConfig({ GOOGLE_LOGIN_CLIENT_ID: "client-1", FACTORY_ALLOWED_EMAILS: "owner@example.com" })).toBeUndefined();
    expect(googleLoginConfig({ GOOGLE_LOGIN_CLIENT_SECRET: "secret-1", FACTORY_ALLOWED_EMAILS: "owner@example.com" })).toBeUndefined();
  });

  it("uses the fake Google only when FACTORY_FAKE_GOOGLE_LOGIN is 1", () => {
    const env = { ...CLIENT, FACTORY_ALLOWED_EMAILS: "owner@example.com" };
    expect(googleLoginConfig({ ...env, FACTORY_FAKE_GOOGLE_LOGIN: "1" })?.fake).toBe(true);
    expect(googleLoginConfig({ ...env, FACTORY_FAKE_GOOGLE_LOGIN: "true" })?.fake).toBe(false);
  });
});

describe("isAllowedEmail: who may sign in", () => {
  const config = googleLoginConfig({ ...CLIENT, FACTORY_ALLOWED_EMAILS: " Owner@Example.com ,second@example.org,," })!;

  it("matches listed addresses case-insensitively after trimming", () => {
    expect(isAllowedEmail("owner@example.com", config)).toBe(true);
    expect(isAllowedEmail("OWNER@EXAMPLE.COM", config)).toBe(true);
    expect(isAllowedEmail(" second@example.org ", config)).toBe(true);
  });

  it("refuses anyone else, including near misses", () => {
    expect(isAllowedEmail("stranger@example.com", config)).toBe(false);
    expect(isAllowedEmail("owner@example.com.evil.test", config)).toBe(false);
    expect(isAllowedEmail("xowner@example.com", config)).toBe(false);
    expect(isAllowedEmail("", config)).toBe(false);
  });
});

// ID tokens signed in the test, as Google would sign them, with keys made here.
function rsaKey(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } as JsonWebKey & { kid: string } };
}
const GOOGLE_KEY = rsaKey("google-key-1");
const OTHER_KEY = rsaKey("google-key-1");
const NOW = Date.parse("2026-12-04T12:00:00Z");
const CLIENT_ID = "client-1.apps.googleusercontent.com";
const NONCE = "nonce-abc";

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function jwt(claims: Record<string, unknown>, options: { header?: Record<string, unknown>; key?: KeyObject } = {}): string {
  const header = { alg: "RS256", kid: GOOGLE_KEY.kid, typ: "JWT", ...options.header };
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = sign("RSA-SHA256", Buffer.from(input), options.key ?? GOOGLE_KEY.privateKey);
  return `${input}.${base64url(signature)}`;
}

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const seconds = Math.floor(NOW / 1000);
  return {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: "1234567890",
    email: "owner@example.com",
    email_verified: true,
    nonce: NONCE,
    iat: seconds - 60,
    exp: seconds + 3540,
    ...overrides,
  };
}

const expected = {
  clientId: CLIENT_ID,
  nonce: NONCE,
  now: NOW,
  key: async (kid: string) => (kid === GOOGLE_KEY.kid ? GOOGLE_KEY.jwk : undefined),
};

describe("verifyIdToken: the ID token Google returns", () => {
  it("accepts a token signed by Google's key for this client, with this attempt's nonce", async () => {
    expect(await verifyIdToken(jwt(claims()), expected)).toEqual({ ok: true, email: "owner@example.com", emailVerified: true });
  });

  it("accepts Google's issuer without the scheme too", async () => {
    expect((await verifyIdToken(jwt(claims({ iss: "accounts.google.com" })), expected)).ok).toBe(true);
  });

  it("reports an unverified address, for the allow-list step to refuse", async () => {
    expect(await verifyIdToken(jwt(claims({ email_verified: false })), expected)).toEqual({ ok: true, email: "owner@example.com", emailVerified: false });
    expect(await verifyIdToken(jwt(claims({ email_verified: undefined })), expected)).toMatchObject({ emailVerified: false });
    expect(await verifyIdToken(jwt(claims({ email_verified: "yes" })), expected)).toMatchObject({ emailVerified: false });
  });

  it("refuses a bad signature: another key under Google's key id", async () => {
    expect(await verifyIdToken(jwt(claims(), { key: OTHER_KEY.privateKey }), expected)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("refuses claims changed after signing", async () => {
    const [header, , signature] = jwt(claims()).split(".");
    const forged = `${header}.${base64url(JSON.stringify(claims({ email: "boss@example.com" })))}.${signature}`;
    expect(await verifyIdToken(forged, expected)).toEqual({ ok: false, reason: "bad-signature" });
  });

  it("refuses a key Google doesn't publish", async () => {
    expect(await verifyIdToken(jwt(claims(), { header: { kid: "made-up" } }), expected)).toEqual({ ok: false, reason: "unknown-key" });
    expect(await verifyIdToken(jwt(claims(), { header: { kid: undefined } }), expected)).toEqual({ ok: false, reason: "unknown-key" });
  });

  it("refuses any algorithm but RS256, unsigned tokens included", async () => {
    const unsigned = `${base64url(JSON.stringify({ alg: "none", kid: GOOGLE_KEY.kid }))}.${base64url(JSON.stringify(claims()))}.`;
    expect(await verifyIdToken(unsigned, expected)).toEqual({ ok: false, reason: "unsupported-algorithm" });
    expect(await verifyIdToken(jwt(claims(), { header: { alg: "HS256" } }), expected)).toEqual({ ok: false, reason: "unsupported-algorithm" });
  });

  it("refuses something that isn't a JWT", async () => {
    for (const token of ["", "abc", "a.b", "a.b.c.d", "!!.!!.!!"]) {
      expect(await verifyIdToken(token, expected)).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("refuses another issuer", async () => {
    expect(await verifyIdToken(jwt(claims({ iss: "https://evil.example.com" })), expected)).toEqual({ ok: false, reason: "wrong-issuer" });
    expect(await verifyIdToken(jwt(claims({ iss: undefined })), expected)).toEqual({ ok: false, reason: "wrong-issuer" });
  });

  it("refuses a token for another client", async () => {
    expect(await verifyIdToken(jwt(claims({ aud: "other-client" })), expected)).toEqual({ ok: false, reason: "wrong-audience" });
    expect(await verifyIdToken(jwt(claims({ aud: undefined })), expected)).toEqual({ ok: false, reason: "wrong-audience" });
  });

  it("accepts several audiences only when this client is among them and is the authorized party", async () => {
    expect((await verifyIdToken(jwt(claims({ aud: [CLIENT_ID, "other"], azp: CLIENT_ID })), expected)).ok).toBe(true);
    expect(await verifyIdToken(jwt(claims({ aud: [CLIENT_ID, "other"], azp: "other" })), expected)).toEqual({ ok: false, reason: "wrong-audience" });
    expect(await verifyIdToken(jwt(claims({ aud: ["other"], azp: CLIENT_ID })), expected)).toEqual({ ok: false, reason: "wrong-audience" });
  });

  it("refuses an expired token", async () => {
    const seconds = Math.floor(NOW / 1000);
    expect(await verifyIdToken(jwt(claims({ exp: seconds - 1 })), expected)).toEqual({ ok: false, reason: "expired" });
    expect(await verifyIdToken(jwt(claims({ exp: seconds })), expected)).toEqual({ ok: false, reason: "expired" });
    expect(await verifyIdToken(jwt(claims({ exp: undefined })), expected)).toEqual({ ok: false, reason: "expired" });
    expect(await verifyIdToken(jwt(claims({ exp: "never" })), expected)).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a token issued in the future", async () => {
    const seconds = Math.floor(NOW / 1000);
    expect(await verifyIdToken(jwt(claims({ iat: seconds + 3600 })), expected)).toEqual({ ok: false, reason: "issued-in-future" });
  });

  it("refuses another attempt's nonce, or none", async () => {
    expect(await verifyIdToken(jwt(claims({ nonce: "nonce-xyz" })), expected)).toEqual({ ok: false, reason: "wrong-nonce" });
    expect(await verifyIdToken(jwt(claims({ nonce: undefined })), expected)).toEqual({ ok: false, reason: "wrong-nonce" });
  });

  it("refuses a token without an address", async () => {
    expect(await verifyIdToken(jwt(claims({ email: undefined })), expected)).toEqual({ ok: false, reason: "no-email" });
  });
});

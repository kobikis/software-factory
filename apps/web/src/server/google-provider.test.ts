import { describe, expect, it } from "vitest";
import { GOOGLE_JWKS_URI, GOOGLE_TOKEN_ENDPOINT, RealGoogle } from "./google-provider";

// The real adapter on a stubbed fetch: it never reaches Google.

const KEY_A = { kty: "RSA", kid: "a", n: "nA", e: "AQAB", use: "sig", alg: "RS256" };
const KEY_B = { kty: "RSA", kid: "b", n: "nB", e: "AQAB", use: "sig", alg: "RS256" };

function stubGoogle(keySets: Array<Array<typeof KEY_A>>, cacheControl = "public, max-age=3600") {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  let next = 0;
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === GOOGLE_JWKS_URI) {
      const keys = keySets[Math.min(next++, keySets.length - 1)];
      return Response.json({ keys }, { headers: { "cache-control": cacheControl } });
    }
    if (url === GOOGLE_TOKEN_ENDPOINT) {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("code") !== "good-code") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ id_token: "the-id-token", access_token: "an-access-token", expires_in: 3599, token_type: "Bearer" });
    }
    return new Response(null, { status: 404 });
  };
  return { fetch, calls, jwksCalls: () => calls.filter((call) => call.url === GOOGLE_JWKS_URI).length };
}

describe("RealGoogle: Google's endpoints", () => {
  it("sends the owner to Google's own consent screen", () => {
    expect(new RealGoogle().authorizationEndpoint()).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  });

  it("exchanges the code with the PKCE verifier and keeps only the ID token", async () => {
    const google = stubGoogle([]);
    const exchange = { codeVerifier: "verifier", redirectUri: "http://127.0.0.1:3000/api/auth/google/callback", clientId: "client-1", clientSecret: "secret-1" };
    const real = new RealGoogle({ fetch: google.fetch });
    expect(await real.exchangeCode({ ...exchange, code: "good-code" })).toBe("the-id-token");
    const sent = new URLSearchParams(String(google.calls[0]!.init?.body));
    expect(Object.fromEntries(sent)).toEqual({
      grant_type: "authorization_code",
      code: "good-code",
      code_verifier: "verifier",
      redirect_uri: exchange.redirectUri,
      client_id: "client-1",
      client_secret: "secret-1",
    });
    expect(await real.exchangeCode({ ...exchange, code: "used-code" })).toBeUndefined();
  });

  it("caches Google's signing keys", async () => {
    const google = stubGoogle([[KEY_A]]);
    const real = new RealGoogle({ fetch: google.fetch, now: () => 0 });
    expect(await real.signingKey("a")).toMatchObject({ kid: "a" });
    expect(await real.signingKey("a")).toMatchObject({ kid: "a" });
    expect(google.jwksCalls()).toBe(1);
  });

  it("refetches the keys when Google's max-age runs out", async () => {
    let now = 0;
    const google = stubGoogle([[KEY_A], [KEY_B]], "max-age=600");
    const real = new RealGoogle({ fetch: google.fetch, now: () => now });
    await real.signingKey("a");
    now = 601_000;
    expect(await real.signingKey("b")).toMatchObject({ kid: "b" });
    expect(await real.signingKey("a")).toBeUndefined();
    expect(google.jwksCalls()).toBe(2);
  });

  it("refetches for an unknown key id after Google rotates its keys, at most once a minute", async () => {
    let now = 0;
    const google = stubGoogle([[KEY_A], [KEY_A, KEY_B]]);
    const real = new RealGoogle({ fetch: google.fetch, now: () => now });
    await real.signingKey("a");
    expect(await real.signingKey("made-up")).toBeUndefined();
    expect(google.jwksCalls()).toBe(1);
    now = 61_000;
    expect(await real.signingKey("b")).toMatchObject({ kid: "b" });
    expect(google.jwksCalls()).toBe(2);
  });
});

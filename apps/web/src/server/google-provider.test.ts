import { describe, expect, it } from "vitest";
import { GOOGLE_JWKS_URI, GOOGLE_REVOKE_ENDPOINT, GOOGLE_TOKEN_ENDPOINT, RealGoogle, RealGoogleAssistant } from "./google-provider";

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

describe("RealGoogleAssistant: Google's endpoints for the Assistant's grant", () => {
  function stub(answers: { token?: Response; revoke?: Response }) {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === GOOGLE_TOKEN_ENDPOINT) return answers.token ?? new Response(null, { status: 500 });
      if (url === GOOGLE_REVOKE_ENDPOINT) return answers.revoke ?? new Response(null, { status: 500 });
      return new Response(null, { status: 404 });
    };
    return { fetch, calls };
  }

  it("redeems the code with the PKCE verifier and keeps the refresh token, the scope and the ID token", async () => {
    const google = stub({
      token: Response.json({ refresh_token: "1//refresh", access_token: "ya29.access", scope: "openid email", id_token: "id.token.x", expires_in: 3599 }),
    });
    const real = new RealGoogleAssistant({ fetch: google.fetch });

    const grant = await real.redeemCode({ code: "the-code", codeVerifier: "verifier", redirectUri: "http://127.0.0.1:3000/api/connections/google/callback", clientId: "c", clientSecret: "s" });

    expect(grant).toEqual({ refreshToken: "1//refresh", accessToken: "ya29.access", scope: "openid email", idToken: "id.token.x" });
    expect(google.calls[0]!.url).toBe(GOOGLE_TOKEN_ENDPOINT);
    expect(Object.fromEntries(new URLSearchParams(String(google.calls[0]!.init?.body)))).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: "verifier",
      redirect_uri: "http://127.0.0.1:3000/api/connections/google/callback",
      client_id: "c",
      client_secret: "s",
    });
    expect(await new RealGoogleAssistant({ fetch: stub({ token: Response.json({ error: "invalid_grant" }, { status: 400 }) }).fetch }).redeemCode({ code: "x", codeVerifier: "v", redirectUri: "r", clientId: "c", clientSecret: "s" })).toBeUndefined();
  });

  it("revokes with the token in the request body, never in the URL", async () => {
    const google = stub({ revoke: new Response(null, { status: 200 }) });
    const real = new RealGoogleAssistant({ fetch: google.fetch });

    expect(await real.revoke("1//secret-refresh")).toBe("revoked");

    expect(google.calls[0]!.url).toBe("https://oauth2.googleapis.com/revoke");
    expect(google.calls[0]!.init?.method).toBe("POST");
    expect(String(google.calls[0]!.init?.body)).toBe("token=1%2F%2Fsecret-refresh");
    expect(google.calls[0]!.url).not.toContain("secret-refresh");
  });

  it("tells a token Google no longer knows from a revoke that didn't get through", async () => {
    expect(await new RealGoogleAssistant({ fetch: stub({ revoke: Response.json({ error: "invalid_token" }, { status: 400 }) }).fetch }).revoke("t")).toBe("unknown-token");
    expect(await new RealGoogleAssistant({ fetch: stub({ revoke: new Response(null, { status: 503 }) }).fetch }).revoke("t")).toBe("failed");
    const offline = new RealGoogleAssistant({
      fetch: async () => {
        throw new Error("offline");
      },
    });
    expect(await offline.revoke("t")).toBe("failed");
  });
});

import { describe, expect, it } from "vitest";
import { hasBearerToken, isOwnerSession, onRequestedHost, ownerAuthPolicy, ownerSessionValue } from "./owner-auth";

const TOKEN = "a".repeat(64);

describe("ownerAuthPolicy: who may use the UI and its API", () => {
  it("requires the owner token whenever one is set", () => {
    expect(ownerAuthPolicy({ FACTORY_OWNER_TOKEN: TOKEN })).toEqual({ mode: "token", token: TOKEN });
  });

  it("lets the canned demo on loopback run without a token", () => {
    expect(ownerAuthPolicy({})).toEqual({ mode: "open" });
    expect(ownerAuthPolicy({ FACTORY_LISTEN_HOST: "127.0.0.1" })).toEqual({ mode: "open" });
    expect(ownerAuthPolicy({ FACTORY_LISTEN_HOST: "::1" })).toEqual({ mode: "open" });
  });

  it("refuses to serve beyond loopback without a token", () => {
    const policy = ownerAuthPolicy({ FACTORY_LISTEN_HOST: "100.101.102.103" });
    expect(policy.mode).toBe("refuse");
  });

  it("always requires a token with real agents, who can reach the server from their sandboxes", () => {
    const policy = ownerAuthPolicy({ FACTORY_AGENT_RUNNER: "sandcastle", FACTORY_LISTEN_HOST: "127.0.0.1" });
    expect(policy.mode).toBe("refuse");
  });

  it("refuses a token too short to be a secret", () => {
    expect(ownerAuthPolicy({ FACTORY_OWNER_TOKEN: "hunter2" }).mode).toBe("refuse");
  });
});

describe("the owner's session cookie", () => {
  it("holds a keyed hash of the token, never the token itself", () => {
    const value = ownerSessionValue(TOKEN);
    expect(value).not.toContain(TOKEN);
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(isOwnerSession(value, TOKEN)).toBe(true);
  });

  it("is refused when missing, forged or made from another token", () => {
    expect(isOwnerSession(undefined, TOKEN)).toBe(false);
    expect(isOwnerSession("", TOKEN)).toBe(false);
    expect(isOwnerSession(TOKEN, TOKEN)).toBe(false);
    expect(isOwnerSession(ownerSessionValue("b".repeat(64)), TOKEN)).toBe(false);
  });
});

describe("onRequestedHost", () => {
  it("keeps the host the browser asked for, not the name the server knows itself by", () => {
    const request = new Request("http://localhost:3100/settings", { headers: { host: "127.0.0.1:3100" } });
    expect(onRequestedHost("/login?next=%2Fsettings", request).href).toBe("http://127.0.0.1:3100/login?next=%2Fsettings");
  });
});

describe("hasBearerToken", () => {
  it("accepts only the exact bearer token", () => {
    expect(hasBearerToken("Bearer secret-1", "secret-1")).toBe(true);
    expect(hasBearerToken("Bearer secret-2", "secret-1")).toBe(false);
    expect(hasBearerToken("secret-1", "secret-1")).toBe(false);
    expect(hasBearerToken(null, "secret-1")).toBe(false);
  });
});

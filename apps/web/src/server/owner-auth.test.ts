import { describe, expect, it } from "vitest";
import { hasBearerToken, isOwnerSession, onRequestedHost, ownerAuthPolicy, ownerSessionValue, returnPath } from "./owner-auth";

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

  it("refuses the test-only fake Google with real agents or beyond loopback, where anyone could sign in through it", () => {
    const fake = { FACTORY_OWNER_TOKEN: TOKEN, FACTORY_FAKE_GOOGLE_LOGIN: "1" };
    expect(ownerAuthPolicy(fake)).toEqual({ mode: "token", token: TOKEN });
    expect(ownerAuthPolicy({ ...fake, FACTORY_AGENT_RUNNER: "sandcastle" }).mode).toBe("refuse");
    expect(ownerAuthPolicy({ ...fake, FACTORY_LISTEN_HOST: "100.101.102.103" }).mode).toBe("refuse");
  });

  it("refuses the Assistant's test-only fake Google with real agents or beyond loopback, where its open routes would answer anyone", () => {
    const fake = { FACTORY_OWNER_TOKEN: TOKEN, FACTORY_FAKE_GOOGLE_ASSISTANT: "1" };
    expect(ownerAuthPolicy(fake)).toEqual({ mode: "token", token: TOKEN });
    expect(ownerAuthPolicy({ ...fake, FACTORY_AGENT_RUNNER: "sandcastle" })).toEqual({
      mode: "refuse",
      reason: "FACTORY_FAKE_GOOGLE_ASSISTANT is a test-only fake Google: never use it with real agents or beyond loopback.",
    });
    expect(ownerAuthPolicy({ ...fake, FACTORY_LISTEN_HOST: "100.101.102.103" }).mode).toBe("refuse");
  });

  it("refuses the Assistant's test-only fake GitHub with real agents or beyond loopback, where its open API would answer anyone", () => {
    const fake = { FACTORY_OWNER_TOKEN: TOKEN, FACTORY_FAKE_GITHUB_ASSISTANT: "1" };
    expect(ownerAuthPolicy(fake)).toEqual({ mode: "token", token: TOKEN });
    expect(ownerAuthPolicy({ ...fake, FACTORY_AGENT_RUNNER: "sandcastle" })).toEqual({
      mode: "refuse",
      reason: "FACTORY_FAKE_GITHUB_ASSISTANT is a test-only fake GitHub: never use it with real agents or beyond loopback.",
    });
    expect(ownerAuthPolicy({ ...fake, FACTORY_LISTEN_HOST: "100.101.102.103" }).mode).toBe("refuse");
  });

  it("refuses the test-only fake MCP server with real agents or beyond loopback, where it would answer anyone and call every name public", () => {
    const fake = { FACTORY_OWNER_TOKEN: TOKEN, FACTORY_FAKE_MCP: "1" };
    expect(ownerAuthPolicy(fake)).toEqual({ mode: "token", token: TOKEN });
    expect(ownerAuthPolicy({ ...fake, FACTORY_AGENT_RUNNER: "sandcastle" })).toEqual({
      mode: "refuse",
      reason: "FACTORY_FAKE_MCP is a test-only fake MCP server: never use it with real agents or beyond loopback.",
    });
    expect(ownerAuthPolicy({ ...fake, FACTORY_LISTEN_HOST: "100.101.102.103" }).mode).toBe("refuse");
  });

  it("refuses the Skill Library's test-only fake GitHub with real agents or beyond loopback, where a made-up Skill could reach real Runs", () => {
    const fake = { FACTORY_OWNER_TOKEN: TOKEN, FACTORY_FAKE_SKILL_SOURCE: "1" };
    expect(ownerAuthPolicy(fake)).toEqual({ mode: "token", token: TOKEN });
    expect(ownerAuthPolicy({ ...fake, FACTORY_AGENT_RUNNER: "sandcastle" })).toEqual({
      mode: "refuse",
      reason: "FACTORY_FAKE_SKILL_SOURCE is a test-only fake GitHub for Skills: never use it with real agents or beyond loopback.",
    });
    expect(ownerAuthPolicy({ ...fake, FACTORY_LISTEN_HOST: "100.101.102.103" }).mode).toBe("refuse");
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

describe("returnPath: where a login may send the owner afterwards", () => {
  it("keeps a path on this server, with its query and fragment", () => {
    expect(returnPath("/settings")).toBe("/settings");
    expect(returnPath("/inbox?item=i-1&focus=decision")).toBe("/inbox?item=i-1&focus=decision");
    expect(returnPath("/orders/o-1#runs")).toBe("/orders/o-1#runs");
    expect(returnPath("/")).toBe("/");
  });

  it("sends anything that could leave this server to the home page", () => {
    for (const next of [
      "https://evil.example.com/",
      "//evil.example.com/",
      "/\\evil.example.com/",
      "\\evil.example.com",
      "/\t/evil.example.com",
      "/\n/evil.example.com",
      "\t//evil.example.com",
      " //evil.example.com",
      "javascript:alert(1)",
      "evil.example.com",
      "settings",
      "",
    ]) {
      expect(returnPath(next), JSON.stringify(next)).toBe("/");
    }
  });

  it("goes home when there is no path at all", () => {
    expect(returnPath(undefined)).toBe("/");
    expect(returnPath(null)).toBe("/");
    expect(returnPath(42)).toBe("/");
  });
});

describe("the owner session npm run restart:drain sends", () => {
  it("is the cookie this server takes as the owner's", async () => {
    const { ownerSessionCookie } = await import("../../../../packages/service/src/restart-drain.ts");
    expect(isOwnerSession(ownerSessionCookie(TOKEN), TOKEN)).toBe(true);
  });
});

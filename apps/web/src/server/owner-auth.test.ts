import { describe, expect, it } from "vitest";
import { ownerSessionValue } from "@software-factory/foreman/owner-session";
import { hasBearerToken, isCrossOriginWrite, isOwnerSession, onRequestedHost, ownerAuthPolicy, returnPath } from "./owner-auth";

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

  it("refuses the Skill Library's test-only fake GitHub with real agents or beyond loopback, where a made-up Skill could reach real Runs", () => {
    const fake = { FACTORY_OWNER_TOKEN: TOKEN, FACTORY_FAKE_SKILL_SOURCE: "1" };
    expect(ownerAuthPolicy(fake)).toEqual({ mode: "token", token: TOKEN });
    expect(ownerAuthPolicy({ ...fake, FACTORY_AGENT_RUNNER: "sandcastle" })).toEqual({
      mode: "refuse",
      reason: "FACTORY_FAKE_SKILL_SOURCE is a test-only fake GitHub for Skills: never use it with real agents or beyond loopback.",
    });
    expect(ownerAuthPolicy({ ...fake, FACTORY_LISTEN_HOST: "100.101.102.103" }).mode).toBe("refuse");
  });

  it("refuses the test-only fake MCP servers with real agents or beyond loopback, where they would stand in for the owner's servers", () => {
    const fake = { FACTORY_OWNER_TOKEN: TOKEN, FACTORY_FAKE_MCP: "1" };
    expect(ownerAuthPolicy(fake)).toEqual({ mode: "token", token: TOKEN });
    expect(ownerAuthPolicy({ ...fake, FACTORY_AGENT_RUNNER: "sandcastle" })).toEqual({
      mode: "refuse",
      reason: "FACTORY_FAKE_MCP is a test-only fake for MCP servers: never use it with real agents or beyond loopback.",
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

describe("isCrossOriginWrite: another page asking the browser to change something here", () => {
  const request = (method: string, headers: Record<string, string>) => new Request("http://localhost:3000/api/commands", { method, headers: { host: "127.0.0.1:3000", ...headers } });

  it("is a write the browser says came from anywhere but this origin, another port of this machine included", () => {
    expect(isCrossOriginWrite(request("POST", { "sec-fetch-site": "same-site" }))).toBe(true);
    expect(isCrossOriginWrite(request("DELETE", { "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(isCrossOriginWrite(request("POST", { "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:3000" }))).toBe(false);
  });

  it("goes by the Origin when the browser says nothing else", () => {
    expect(isCrossOriginWrite(request("POST", { origin: "http://127.0.0.1:8080" }))).toBe(true);
    expect(isCrossOriginWrite(request("POST", { origin: "null" }))).toBe(true);
    expect(isCrossOriginWrite(request("POST", { origin: "http://127.0.0.1:3000" }))).toBe(false);
  });

  it("is never a read, nor what isn't sent by a browser", () => {
    expect(isCrossOriginWrite(request("GET", { "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isCrossOriginWrite(request("POST", {}))).toBe(false);
  });
});

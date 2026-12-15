import { describe, expect, it, vi } from "vitest";
import { InMemoryConnectionSecrets } from "./fakes/index.ts";
import { forgetRetiredConnectionSecrets, RETIRED_CONNECTION_SECRET_NAMES, retiredGoogleGrantNotice, type ConnectionSecretName, type ConnectionSecrets } from "./index.ts";

// The retired Google for the Assistant (spec #225): an upgraded factory
// deletes what it kept through the ConnectionSecrets port, and keeps the rest.

/** Values built at run time, so no token-shaped text sits in the source. */
const planted = (name: string) => ["planted", name, String(process.pid)].join("-");

describe("forgetting the retired Google for the Assistant's secrets", () => {
  it("deletes each one still stored, and leaves every other secret alone", async () => {
    const secrets = new InMemoryConnectionSecrets({
      "google-assistant-refresh": planted("refresh"),
      "google-assistant-client-id": planted("client-id"),
      "google-assistant-client-secret": planted("client-secret"),
      "google-assistant-grant": '{"account":"owner@example.com"}',
      "telegram-bot": planted("telegram"),
    });

    expect(await forgetRetiredConnectionSecrets(secrets)).toEqual({
      deleted: ["google-assistant-client-id", "google-assistant-client-secret", "google-assistant-refresh", "google-assistant-grant"],
      failed: [],
    });

    for (const name of RETIRED_CONNECTION_SECRET_NAMES) expect(await secrets.read(name)).toBeUndefined();
    expect(await secrets.read("telegram-bot")).toBe(planted("telegram"));
  });

  it("is no error when none is stored, so it runs at every start", async () => {
    const secrets = new InMemoryConnectionSecrets();
    expect(await forgetRetiredConnectionSecrets(secrets)).toEqual({ deleted: [], failed: [] });
    expect(await forgetRetiredConnectionSecrets(secrets)).toEqual({ deleted: [], failed: [] });
  });

  it("says which it couldn't delete, tries the rest, and never says a value", async () => {
    const stored = new InMemoryConnectionSecrets({ "google-assistant-refresh": planted("refresh"), "google-assistant-grant": "{}" });
    const secrets: ConnectionSecrets = {
      read: (name) => stored.read(name),
      write: (name, value) => stored.write(name, value),
      delete: async (name: ConnectionSecretName) => {
        if (name === "google-assistant-refresh") throw new Error("The Keychain is locked.");
        return stored.delete(name);
      },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      expect(await forgetRetiredConnectionSecrets(secrets)).toEqual({ deleted: ["google-assistant-grant"], failed: ["google-assistant-refresh"] });
      expect(await stored.read("google-assistant-grant")).toBeUndefined();
      expect(logged.mock.calls.flat().join(" ")).toContain("The Keychain is locked.");
      expect(logged.mock.calls.flat().join(" ")).not.toContain(planted("refresh"));
    } finally {
      logged.mockRestore();
    }
  });

  it("has a notice for the owner only when a Google grant was deleted: its refresh token or its record", () => {
    expect(retiredGoogleGrantNotice(["google-assistant-refresh"])).toContain("https://myaccount.google.com/permissions");
    expect(retiredGoogleGrantNotice(["google-assistant-grant"])).toContain("https://myaccount.google.com/permissions");
    expect(retiredGoogleGrantNotice(["google-assistant-client-id", "google-assistant-client-secret", "google-assistant-testing"])).toBeUndefined();
    expect(retiredGoogleGrantNotice([])).toBeUndefined();
  });
});

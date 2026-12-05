import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionSecretsChoice } from "./connection-secrets";

afterEach(() => vi.restoreAllMocks());

describe("where connection secrets are kept", () => {
  it("is the Keychain on macOS and memory elsewhere, unless FACTORY_CONNECTION_SECRETS says", () => {
    expect(connectionSecretsChoice({}, "darwin")).toEqual({ kept: "keychain" });
    expect(connectionSecretsChoice({}, "linux")).toEqual({ kept: "memory" });
    expect(connectionSecretsChoice({ FACTORY_CONNECTION_SECRETS: "memory" }, "darwin")).toEqual({ kept: "memory" });
    expect(connectionSecretsChoice({ FACTORY_CONNECTION_SECRETS: " keychain " }, "darwin")).toEqual({ kept: "keychain" });
  });

  it("refuses to start on macOS with a value it doesn't know, rather than lose saved secrets at the next restart", () => {
    expect(connectionSecretsChoice({ FACTORY_CONNECTION_SECRETS: "keychian" }, "darwin")).toEqual({
      refuse: 'FACTORY_CONNECTION_SECRETS is "keychian": set it to keychain (the default) or memory.',
    });
  });

  it("keeps them in memory elsewhere, saying it ignored the value", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(connectionSecretsChoice({ FACTORY_CONNECTION_SECRETS: "vault" }, "linux")).toEqual({ kept: "memory" });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("Ignoring FACTORY_CONNECTION_SECRETS=vault"));
  });
});

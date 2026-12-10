import { describe, expect, it } from "vitest";
import { assistantLaunchEnv } from "./assistant-launch-env";
import { mcpHostResolver, mcpLaunchEnv } from "./mcp-connections";

describe("MCP connections on the factory's server (ADR-0017)", () => {
  it("passes on the fake MCP server's address only while the factory runs with the fake", () => {
    const env = { ASSISTANT_RUNTIME: "canned", ASSISTANT_MCP_TEST_BASE: "http://127.0.0.1:9/api/fake-mcp" };

    expect(mcpLaunchEnv(env)).toEqual({ ASSISTANT_RUNTIME: "canned" });
    expect(mcpLaunchEnv({ ...env, FACTORY_FAKE_MCP: "1" })).toEqual({ ...env, FACTORY_FAKE_MCP: "1" });
    // The Assistant's whole launch env drops it the same way.
    expect(assistantLaunchEnv(env)).toEqual({ ASSISTANT_RUNTIME: "canned" });
  });

  it("with the fake, checks URLs against made-up DNS that calls every name public and looks nothing up", async () => {
    expect(await mcpHostResolver({ FACTORY_FAKE_MCP: "1" }).resolve("mcp.notes.example")).toEqual(["93.184.215.14"]);
  });
});

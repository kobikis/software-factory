import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { GatewayMcpConnection } from "../gateway-protocol.ts";
import { gatewayMcp, type McpFetchFn } from "../zone/mcp-gateway.ts";
import { startGateway } from "./gateway.ts";

// Off by default: it reaches a real remote MCP server (ADR-0017) through an Assistant gateway, as the Assistant would.
// Only the owner runs it, against a server that needs no sign-in:
//   SF_MCP_CONTRACT=1 MCP_CONTRACT_URL=https://… npx vitest run packages/assistant/src/gateway/mcp.contract.test.ts
// With MCP_CONTRACT_TOOL=<name> and MCP_CONTRACT_ARGS='<JSON object>' it calls that tool; otherwise the first tool
// whose input schema requires nothing, with no arguments.
const enabled = process.env.SF_MCP_CONTRACT === "1";

describe.runIf(enabled)("the Assistant gateway's MCP client against a real MCP server", () => {
  it("lists the server's tools, and makes the Assistant's call to one set On and pinned as listed", { timeout: 120_000 }, async () => {
    const url = process.env.MCP_CONTRACT_URL ?? "";
    const key = randomBytes(32).toString("base64url");
    const logs: string[] = [];
    const connection: GatewayMcpConnection = { name: "contract", url, signIn: "none", enabled: true, tools: [] };
    const gateway = await startGateway({ key, mcp: [connection] }, { log: (line) => logs.push(line) });
    try {
      const listed = await gateway.listMcpTools("contract");
      expect(listed).toMatchObject({ ok: true });
      if (!listed.ok) return;
      expect(listed.tools.length).toBeGreaterThan(0);
      console.log(`tools: ${listed.tools.map((tool) => tool.name).join(", ")}`);

      const wanted = process.env.MCP_CONTRACT_TOOL;
      const tool =
        wanted === undefined
          ? listed.tools.find((candidate) => !Array.isArray(candidate.inputSchema.required) || candidate.inputSchema.required.length === 0)
          : listed.tools.find((candidate) => candidate.name === wanted);
      expect(tool, "a tool to call (set MCP_CONTRACT_TOOL if none requires nothing)").toBeDefined();
      const args = JSON.parse(process.env.MCP_CONTRACT_ARGS ?? "{}") as Record<string, unknown>;

      // Set Ask first: the Assistant's own call is refused without reaching the server.
      gateway.setMcpConnections([{ ...connection, tools: [{ name: tool!.name, switch: "ask", pinned: tool! }] }]);
      const call = gatewayMcp(globalThis.fetch as McpFetchFn, `http://127.0.0.1:${gateway.port}`, key);
      await expect(call("contract", tool!.name, args)).rejects.toThrow(/Ask/);

      // Then On, pinned as listed: the call goes through, text only.
      gateway.setMcpConnections([{ ...connection, tools: [{ name: tool!.name, switch: "on", pinned: tool! }] }]);
      const answer = await call("contract", tool!.name, args);
      expect(Array.isArray(answer.content)).toBe(true);
      for (const part of answer.content) if (part.type !== "text") expect(Object.keys(part)).toEqual(["type"]);
      console.log(`${tool!.name} answered ${answer.isError ? "with an error" : "fine"}: ${answer.content.length} piece(s)`);

      // The log names the connection and tool only: never the URL, the arguments or the answer.
      expect(logs.join("\n")).not.toContain(url);
      expect(logs).toContain(`The Assistant gateway called MCP connection contract, tool ${tool!.name}${answer.isError ? " (the tool said it failed)" : ""}`);
    } finally {
      await gateway.close();
    }
  });
});

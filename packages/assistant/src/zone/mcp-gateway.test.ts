import { describe, expect, it } from "vitest";
import { NotConnectedError } from "./not-connected.ts";
import { gatewayMcp, MCP_GATEWAY_DOWN, type McpFetchFn } from "./mcp-gateway.ts";

// The Assistant's calls to an MCP connection's On tools (ADR-0017): only
// through its Assistant gateway's /mcp/<name> route, carrying the gateway's
// key, never to the server itself; without a gateway, nothing at all.

const GATEWAY = "http://127.0.0.1:4100";
const KEY = "sf-gateway-test-key";

function recorded(answer: () => Promise<Response>) {
  const sent: { url: string; init: Parameters<McpFetchFn>[1] }[] = [];
  const post: McpFetchFn = (url, init) => {
    sent.push({ url, init });
    return answer();
  };
  return { post, sent };
}

describe("the Assistant's MCP calls through its gateway", () => {
  it("posts the tool and its arguments to /mcp/<name> with the gateway's key, and takes the gateway's answer", async () => {
    const { post, sent } = recorded(async () => Response.json({ isError: false, content: [{ type: "text", text: "Two notes." }, { type: "image" }] }));
    const call = gatewayMcp(post, GATEWAY, KEY);

    expect(await call("notes", "search_notes", { query: "plans" })).toEqual({ isError: false, content: [{ type: "text", text: "Two notes." }, { type: "image" }] });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`${GATEWAY}/mcp/notes`);
    expect(sent[0]!.init.method).toBe("POST");
    expect(sent[0]!.init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(sent[0]!.init.body)).toEqual({ tool: "search_notes", arguments: { query: "plans" } });
    expect(sent[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails with the gateway's own words when it refuses the call", async () => {
    const { post } = recorded(async () =>
      Response.json({ error: { type: "changed", message: "The MCP server changed search_notes since the owner pinned it." } }, { status: 403, headers: { "x-sf-gateway": "changed" } }),
    );

    await expect(gatewayMcp(post, GATEWAY, KEY)("notes", "search_notes", {})).rejects.toThrow("The MCP server changed search_notes since the owner pinned it.");
  });

  it("says the connection isn't reachable, gateway-down, when the gateway doesn't answer, and when there is no gateway at all", async () => {
    const { post } = recorded(() => Promise.reject(new Error("connect ECONNREFUSED")));

    const down = gatewayMcp(post, GATEWAY, KEY)("notes", "search_notes", {});
    await expect(down).rejects.toBeInstanceOf(NotConnectedError);
    await expect(down).rejects.toThrow(/notes isn't reachable.*gateway-down/);
    await expect(MCP_GATEWAY_DOWN("notes", "search_notes", {})).rejects.toThrow(/notes isn't reachable.*gateway-down/);
  });

  it("takes only text and type from the answer, never anything else the gateway's reply might hold", async () => {
    const { post } = recorded(async () => Response.json({ isError: "yes", content: [{ type: "text", text: "a", extra: 1 }, { type: "image", data: "aGk=" }, "junk"], more: true }));

    expect(await gatewayMcp(post, GATEWAY, KEY)("notes", "search_notes", {})).toEqual({
      isError: false,
      content: [{ type: "text", text: "a" }, { type: "image" }, { type: "unknown" }],
    });
  });
});

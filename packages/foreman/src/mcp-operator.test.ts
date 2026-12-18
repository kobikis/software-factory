import { describe, expect, it } from "vitest";
import { mcpOperator } from "./mcp-operator.ts";

// An MCP connection's operator (#256, ADR-0017): who runs the server its URL
// names. A read from one connection doesn't close another's On tools when the
// two have the same operator, so this is a security boundary: two different
// operators must never come out the same.

describe("an MCP connection's operator", () => {
  it.each([
    ["https://gmailmcp.googleapis.com/mcp/v1", "googleapis.com"],
    ["https://calendarmcp.googleapis.com/mcp/v1", "googleapis.com"],
    ["https://mcp.notion.com/mcp", "notion.com"],
    ["https://notion.com/mcp", "notion.com"],
    ["https://a.b.c.example.org/mcp", "example.org"],
  ])("is the registrable domain of the host: %s → %s", (url, operator) => {
    expect(mcpOperator(url)).toBe(operator);
  });

  it("ignores case, a trailing dot, the port, the path and the query", () => {
    for (const url of ["https://MCP.Example.COM/mcp", "https://mcp.example.com./mcp", "https://api.example.com:8443/x?y=1#z"]) {
      expect(mcpOperator(url)).toBe("example.com");
    }
  });

  it.each([
    ["https://a.example.co.uk/mcp", "example.co.uk"],
    ["https://mcp.example.com.au/mcp", "example.com.au"],
    ["https://x.y.example.co.jp/mcp", "example.co.jp"],
    ["https://mcp.example.com.br/mcp", "example.com.br"],
    ["https://mcp.example.co.nz/mcp", "example.co.nz"],
  ])("keeps a multi-label public suffix whole: %s → %s", (url, operator) => {
    expect(mcpOperator(url)).toBe(operator);
  });

  it("never groups two operators under a multi-label suffix it doesn't list: a generic second level under a country code counts as one", () => {
    // Not in the built-in list: still never `co.xx` for both.
    expect(mcpOperator("https://mcp.alice.co.xx/mcp")).toBe("alice.co.xx");
    expect(mcpOperator("https://mcp.bob.co.xx/mcp")).toBe("bob.co.xx");
    expect(mcpOperator("https://mcp.alice.org.xx/mcp")).toBe("alice.org.xx");
    // A generic word under a generic top-level domain is an ordinary name.
    expect(mcpOperator("https://mcp.co.com/mcp")).toBe("co.com");
  });

  it("is the whole host when the host is a public suffix itself", () => {
    expect(mcpOperator("https://co.uk/mcp")).toBe("co.uk");
    expect(mcpOperator("https://example.com/mcp")).toBe("example.com");
  });

  const SHARED_HOSTING = [
    "vercel.app",
    "netlify.app",
    "workers.dev",
    "pages.dev",
    "herokuapp.com",
    "onrender.com",
    "fly.dev",
    "github.io",
    "ngrok-free.app",
    "ngrok-free.dev",
    "ngrok.io",
    "trycloudflare.com",
    "run.app",
    "appspot.com",
    "cloudfunctions.net",
    "azurewebsites.net",
    "amazonaws.com",
    "railway.app",
    "deno.dev",
    "replit.app",
    "modal.run",
    // Beyond the issue's list: other hosting where anyone gets a name.
    "web.app",
    "firebaseapp.com",
    "cloudfront.net",
    "gitlab.io",
    "glitch.me",
    "supabase.co",
    "ngrok.app",
    "ngrok.dev",
    "val.run",
    "deno.net",
  ];

  it.each(SHARED_HOSTING)("is the whole host on shared hosting (%s), so two of its customers never share one", (suffix) => {
    expect(mcpOperator(`https://alice.${suffix}/mcp`)).toBe(`alice.${suffix}`);
    expect(mcpOperator(`https://bob.${suffix}/mcp`)).toBe(`bob.${suffix}`);
    expect(mcpOperator(`https://mcp.alice.${suffix}/mcp`)).toBe(`mcp.alice.${suffix}`);
  });

  it("is the whole host on shared hosting deeper in the name, and with a port", () => {
    expect(mcpOperator("https://abc123.execute-api.us-east-1.amazonaws.com/prod/mcp")).toBe("abc123.execute-api.us-east-1.amazonaws.com");
    expect(mcpOperator("https://my-svc-abc-uc.a.run.app/mcp")).toBe("my-svc-abc-uc.a.run.app");
    expect(mcpOperator("https://us-central1-proj.cloudfunctions.net/mcp")).toBe("us-central1-proj.cloudfunctions.net");
    expect(mcpOperator("https://alice.vercel.app:8443/mcp")).toBe("alice.vercel.app:8443");
  });

  it("is the host and the path's first part on a host that serves many operators' servers by path", () => {
    expect(mcpOperator("https://server.smithery.ai/@alice/notes/mcp")).toBe("server.smithery.ai/@alice");
    expect(mcpOperator("https://server.smithery.ai/@bob/notes/mcp")).toBe("server.smithery.ai/@bob");
    expect(mcpOperator("https://server.smithery.ai/notes/mcp")).toBe("server.smithery.ai/notes");
  });

  it.each([
    ["https://localhost/mcp", "localhost"],
    ["https://localhost:8443/mcp", "localhost:8443"],
    ["https://mcp.localhost:8443/mcp", "mcp.localhost:8443"],
    ["https://127.0.0.1/mcp", "127.0.0.1"],
    ["https://127.0.0.1:9000/mcp", "127.0.0.1:9000"],
    ["https://93.184.215.14/mcp", "93.184.215.14"],
    ["https://[::1]:8443/mcp", "[::1]:8443"],
    ["https://[2606:2800:220:1::]/mcp", "[2606:2800:220:1::]"],
    ["https://intranet/mcp", "intranet"],
    ["https://intranet:8080/mcp", "intranet:8080"],
  ])("is the whole host and port for localhost, an IP address or a single-label host: %s → %s", (url, operator) => {
    expect(mcpOperator(url)).toBe(operator);
  });

  it("tells two IP addresses, two ports and two single-label hosts apart", () => {
    expect(mcpOperator("https://93.184.215.14/mcp")).not.toBe(mcpOperator("https://93.184.215.15/mcp"));
    expect(mcpOperator("https://localhost:8443/mcp")).not.toBe(mcpOperator("https://localhost:8444/mcp"));
    expect(mcpOperator("https://alpha/mcp")).not.toBe(mcpOperator("https://beta/mcp"));
  });

  it("is the URL itself when it isn't one, so it shares an operator with nothing else", () => {
    expect(mcpOperator("not a url")).toBe("not a url");
  });
});

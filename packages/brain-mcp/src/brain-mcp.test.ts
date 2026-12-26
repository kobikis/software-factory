import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitBrainStore } from "@software-factory/brain-git";
import { createForeman, type BrainStore } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { afterAll, describe, expect, it } from "vitest";
import { createBrainMcp } from "./index.ts";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** A Brain in a real folder, where this machine's file system decides which spellings name the same page. */
async function gitBrain(): Promise<BrainStore> {
  const root = await mkdtemp(join(tmpdir(), "sf-brain-mcp-test-"));
  roots.push(root);
  return new GitBrainStore({ path: join(root, "brain") });
}

async function setup<B extends BrainStore>(brainStore?: B) {
  const fakes = createFakePorts();
  const ports = { ...fakes, brainStore: brainStore ?? fakes.brainStore };
  ports.repoDocs.set("kobikis/example-app", [{ path: "GLOSSARY.md", content: "# Glossary\n\n**Seat**: one paid user.\n" }]);
  await ports.brainStore.commit({
    message: "A decision",
    pages: [
      { path: "decisions/0001-no-inline-styles.md", content: "# 0001. No inline styles\n\nStyles live in stylesheets.\n" },
      { path: "repos/kobikis/example-app.md", content: "# kobikis/example-app\n" },
    ],
  });
  const foreman = createForeman(ports);
  const mcp = createBrainMcp({ search: foreman.search, readPage: (path) => ports.brainStore.read(path) });
  let nextId = 1;
  async function rpc(method: string, params?: unknown) {
    const response = await mcp(
      new Request("http://127.0.0.1/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, ...(params !== undefined && { params }) }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  }
  return { mcp, rpc, ports };
}

describe("the Brain's MCP server: the search tool agents call", () => {
  it("introduces itself on initialize, with only read tools", async () => {
    const { rpc } = await setup();

    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } });
    expect(init.status).toBe(200);
    expect(init.body.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "software-factory-brain" },
    });

    const list = await rpc("tools/list");
    expect(list.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["search_brain", "read_brain_page"]);
  });

  it("searches the Brain and Target Repo glossaries and ADRs", async () => {
    const { rpc } = await setup();

    const brain = await rpc("tools/call", { name: "search_brain", arguments: { query: "stylesheets" } });
    expect(brain.body.result.isError).toBeFalsy();
    expect(brain.body.result.content[0].text).toContain("decisions/0001-no-inline-styles.md");
    expect(brain.body.result.content[0].text).toContain("3: Styles live in stylesheets.");

    const repo = await rpc("tools/call", { name: "search_brain", arguments: { query: "paid user" } });
    expect(repo.body.result.content[0].text).toContain("kobikis/example-app GLOSSARY.md");
    expect(repo.body.result.content[0].text).toContain("memory://kobikis/example-app/GLOSSARY.md");

    const none = await rpc("tools/call", { name: "search_brain", arguments: { query: "unicorns" } });
    expect(none.body.result.content[0].text).toBe('Nothing in the Brain or the Target Repos\' glossaries and ADRs matches "unicorns".');
  });

  it("reads a whole Brain page, and says so when there is none", async () => {
    const { rpc } = await setup();

    const page = await rpc("tools/call", { name: "read_brain_page", arguments: { path: "decisions/0001-no-inline-styles.md" } });
    expect(page.body.result.content[0].text).toBe("# 0001. No inline styles\n\nStyles live in stylesheets.\n");

    const missing = await rpc("tools/call", { name: "read_brain_page", arguments: { path: "decisions/nope.md" } });
    expect(missing.body.result).toMatchObject({ isError: true, content: [{ text: "There is no Brain page at decisions/nope.md." }] });

    const outside = await rpc("tools/call", { name: "read_brain_page", arguments: { path: "../secrets.md" } });
    expect(outside.body.result.isError).toBe(true);
  });

  it("never lets an agent find or read Holdout Scenarios (ADR-0006)", async () => {
    const { rpc, ports } = await setup();
    const path = "holdout/orders/2026-12-04-add-a-dark-mode-toggle-12345678.md";
    await ports.brainStore.commit({
      message: "Hold out scenarios",
      pages: [{ path, content: "# Holdout Scenarios: Add a dark mode toggle\n\n## H1\n\nA visitor sees zebra stripes.\n" }],
    });

    const search = await rpc("tools/call", { name: "search_brain", arguments: { query: "zebra stripes" } });
    expect(search.body.result.content[0].text).toBe('Nothing in the Brain or the Target Repos\' glossaries and ADRs matches "zebra stripes".');

    const read = await rpc("tools/call", { name: "read_brain_page", arguments: { path } });
    expect(read.body.result).toMatchObject({ isError: true, content: [{ text: `There is no Brain page at ${path}.` }] });
  });

  it("never lets an agent find or read a Benchmark's pages, not even by name", async () => {
    const { rpc, ports } = await setup();
    const path = "benchmark/tasks/zebra-stripes.md";
    await ports.brainStore.commit({ message: "A Benchmark task", pages: [{ path, content: "# Zebra stripes\n\nThe hidden tests look for quokkas.\n" }] });

    for (const query of ["zebra", "quokkas", "benchmark", "zebra-stripes"]) {
      const search = await rpc("tools/call", { name: "search_brain", arguments: { query } });
      expect(search.body.result.content[0].text).toBe(`Nothing in the Brain or the Target Repos' glossaries and ADRs matches "${query}".`);
    }
    const read = await rpc("tools/call", { name: "read_brain_page", arguments: { path } });
    expect(read.body.result).toEqual({ isError: true, content: [{ type: "text", text: `There is no Brain page at ${path}.` }] });
  });

  // The Mac's file system takes `Holdout/x.md` for `holdout/x.md`, and Unicode look-alikes for the letters they fold to.
  it.each([
    "holdout/repos/acme/app.md",
    "Holdout/repos/acme/app.md",
    "HOLDOUT/repos/acme/app.md",
    "holdouT/Repos/acme/app.md",
    "\uff48oldout/repos/acme/app.md",
    "./holdout/repos/acme/app.md",
    "decisions/../holdout/repos/acme/app.md",
    "holdout//repos/acme/app.md",
    "benchmark/tasks/add-greeting.md",
    "Benchmark/tasks/add-greeting.md",
    "BENCHMARK/TASKS/ADD-GREETING.md",
    "benchmar\u212a/tasks/add-greeting.md",
    "\uff42enchmark/tasks/add-greeting.md",
    "hold\u200dout/repos/acme/app.md",
    "./benchmark/tasks/add-greeting.md",
    "decisions/../benchmark/tasks/add-greeting.md",
    "benchmark//tasks/add-greeting.md",
  ])("doesn't read a hidden page out of a real folder by the spelling %j", async (path) => {
    const brain = await gitBrain();
    const { rpc } = await setup(brain);
    await brain.commit({
      message: "Hidden pages",
      pages: [
        { path: "holdout/repos/acme/app.md", content: "# Hidden zebra\n" },
        { path: "benchmark/tasks/add-greeting.md", content: "# Hidden zebra\n" },
      ],
    });

    const read = await rpc("tools/call", { name: "read_brain_page", arguments: { path } });

    expect(read.body.result.isError).toBe(true);
    expect(JSON.stringify(read.body)).not.toContain("zebra");
  });

  it("doesn't find a hidden folder's pages when the folder was named with capitals", async () => {
    const brain = await gitBrain();
    const { rpc } = await setup(brain);
    await brain.commit({ message: "Hidden pages", pages: [{ path: "Benchmark/tasks/add-greeting.md", content: "# Hidden zebra\n" }] });

    const search = await rpc("tools/call", { name: "search_brain", arguments: { query: "zebra" } });

    expect(search.body.result.content[0].text).toMatch(/^Nothing in the Brain/);
  });

  it("offers no way to write the Brain", async () => {
    const brain = createFakePorts().brainStore;
    const { rpc } = await setup(brain);
    const commits = brain.commits.length;

    const call = await rpc("tools/call", { name: "write_brain_page", arguments: { path: "preferences.md", content: "x" } });

    expect(call.body.error).toMatchObject({ code: -32602 });
    expect(brain.commits.length).toBe(commits);
  });

  it("speaks JSON-RPC: notifications get 202, unknown methods and bad JSON get errors, GET is refused", async () => {
    const { mcp, rpc } = await setup();
    const post = (body: string) => mcp(new Request("http://127.0.0.1/api/mcp", { method: "POST", body, headers: { "content-type": "application/json" } }));

    expect((await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).status).toBe(202);
    expect((await rpc("ping")).body.result).toEqual({});
    expect((await rpc("resources/list")).body.error).toMatchObject({ code: -32601 });
    const bad = await post("{not json");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: -32700 } });
    expect((await mcp(new Request("http://127.0.0.1/api/mcp", { method: "GET" }))).status).toBe(405);
  });
});

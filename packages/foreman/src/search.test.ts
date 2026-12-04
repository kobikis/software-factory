import { describe, expect, it } from "vitest";
import { createForeman } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const GLOSSARY = [
  "# Glossary",
  "",
  "**Workspace**:",
  "A tenant's isolated space. Every Workspace has exactly one billing owner.",
  "",
  "**Seat**:",
  "One paid user in a Workspace.",
].join("\n");

const ADR = ["# Billing is per Workspace, not per Seat", "", "We charge each Workspace once a month."].join("\n");

async function setup() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  ports.repoDocs.set("kobikis/example-app", [
    { path: "GLOSSARY.md", content: GLOSSARY },
    { path: "docs/adr/0001-billing-per-workspace.md", content: ADR },
  ]);
  const foreman = createForeman(ports);
  return { ports, foreman };
}

async function startOrder(foreman: ReturnType<typeof createForeman>, request: string, targetRepo = "kobikis/example-app") {
  const started = await foreman.execute({ type: "StartOrder", request, targetRepo });
  if (!started.ok) throw new Error(started.error);
  return started.orderId;
}

describe("full-text search over the Brain and every Target Repo's glossary and ADRs", () => {
  it("finds Brain pages, with the lines that match", async () => {
    const { foreman, ports } = await setup();
    await ports.brainStore.commit({
      message: "A decision",
      pages: [{ path: "decisions/0001-no-inline-styles.md", content: "# 0001. No inline styles\n\nStyles live in stylesheets.\n" }],
    });

    const hits = await foreman.search("stylesheets");

    expect(hits).toEqual([
      {
        source: "brain",
        path: "decisions/0001-no-inline-styles.md",
        title: "0001. No inline styles",
        score: expect.any(Number),
        lines: [{ number: 3, text: "Styles live in stylesheets." }],
      },
    ]);
  });

  it("finds a Target Repo's glossary entries and ADRs, case-insensitively", async () => {
    const { foreman } = await setup();
    await startOrder(foreman, "Add seat-based pricing");

    const hits = await foreman.search("BILLING owner");

    expect(hits).toEqual([
      {
        source: "repo",
        repo: "kobikis/example-app",
        path: "GLOSSARY.md",
        title: "Glossary",
        url: "memory://kobikis/example-app/GLOSSARY.md",
        score: expect.any(Number),
        lines: [{ number: 4, text: "A tenant's isolated space. Every Workspace has exactly one billing owner." }],
      },
    ]);
  });

  it("covers a Target Repo the Brain knows from an earlier Order, without a live one", async () => {
    const { foreman, ports } = await setup();
    await ports.brainStore.commit({
      message: "Repo page",
      pages: [{ path: "repos/kobikis/example-app.md", content: "# kobikis/example-app\n\n## Dossiers\n" }],
    });

    const hits = await foreman.search("charge");

    expect(hits.map((hit) => [hit.source, hit.path])).toEqual([["repo", "docs/adr/0001-billing-per-workspace.md"]]);
  });

  it("needs every word to match, and keeps a quoted phrase together", async () => {
    const { foreman } = await setup();
    await startOrder(foreman, "Anything");

    expect((await foreman.search("workspace seat")).map((hit) => hit.path)).toEqual([
      "docs/adr/0001-billing-per-workspace.md",
      "GLOSSARY.md",
    ]);
    expect((await foreman.search('"paid user"')).map((hit) => hit.path)).toEqual(["GLOSSARY.md"]);
    expect(await foreman.search('"user paid"')).toEqual([]);
    expect(await foreman.search("workspace unicorn")).toEqual([]);
    expect(await foreman.search("   ")).toEqual([]);
  });

  it("ranks pages with more matches first, a title match above all, and honours the limit", async () => {
    const { foreman, ports } = await setup();
    await ports.brainStore.commit({
      message: "Pages",
      pages: [
        { path: "lessons/2026-01-01-one.md", content: "# One\n\ntheming\n" },
        { path: "lessons/2026-01-02-many.md", content: "# Many\n\ntheming theming theming\n" },
        { path: "lessons/2026-01-03-title.md", content: "# Theming\n\nAbout it.\n" },
      ],
    });

    expect((await foreman.search("theming")).map((hit) => hit.path)).toEqual([
      "lessons/2026-01-03-title.md",
      "lessons/2026-01-02-many.md",
      "lessons/2026-01-01-one.md",
    ]);
    expect(await foreman.search("theming", { limit: 1 })).toHaveLength(1);
  });

  it("still searches the Brain when a Target Repo can't be read", async () => {
    const { foreman, ports } = await setup();
    await startOrder(foreman, "Anything", "kobikis/unreadable");
    ports.repoDocs.fail("kobikis/unreadable", new Error("gh: not found"));

    const hits = await foreman.search("preferences");

    expect(hits.map((hit) => hit.path)).toContain("preferences.md");
  });

  it("reads each Target Repo's docs at most once every five minutes", async () => {
    const { foreman, ports } = await setup();
    await startOrder(foreman, "Anything");

    await foreman.search("workspace");
    await foreman.search("seat");
    expect(ports.repoDocs.reads).toEqual(["kobikis/example-app"]);

    await ports.clock.advance(5 * 60_000 + 1);
    await foreman.search("seat");
    expect(ports.repoDocs.reads).toEqual(["kobikis/example-app", "kobikis/example-app"]);
  });
});

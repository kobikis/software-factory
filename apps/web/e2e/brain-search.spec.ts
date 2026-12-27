import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";
import { READINESS_LINE } from "./readiness-lines";

// Agents search the Brain through its MCP server at /api/mcp. The canned PM
// grills two rounds and writes the canned spec; approving it writes the Dossier.

async function orderWithDossier(page: Page, request: string) {
  await page.goto("/");
  await startOrderFromDialog(page, request);
  const conversation = page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author"), hasNotText: READINESS_LINE });
  await expect(conversation.first()).toContainText("Grilling round 1");
  await page.getByLabel("Your answer").fill("1 yes, 2 no");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(conversation.nth(2)).toContainText("Grilling round 2");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
  await page.goto("/inbox");
  await (await openInboxItem(page, request)).getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, request)).toHaveCount(0);
}

async function mcp(request: APIRequestContext, method: string, params?: unknown) {
  const response = await request.post("/api/mcp", {
    headers: { accept: "application/json, text/event-stream", authorization: `Bearer ${process.env.SF_E2E_MCP_TOKEN}` },
    data: { jsonrpc: "2.0", id: 1, method, ...(params !== undefined && { params }) },
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as { result: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } };
}

test("an agent finds an Order's Dossier through the Brain's MCP server, and can read it", async ({ page, request }) => {
  const marker = randomUUID();
  await orderWithDossier(page, `Add a dark mode toggle ${marker}`);

  const tools = await mcp(request, "tools/list");
  expect(tools.result.tools?.map((tool) => tool.name)).toEqual(["search_brain", "read_brain_page"]);

  // The spec Gate's item resolves before the Dossier's commit lands, so wait for the commit.
  let text = "";
  await expect
    .poll(async () => {
      const found = await mcp(request, "tools/call", { name: "search_brain", arguments: { query: marker } });
      text = found.result.content![0]!.text;
      return text;
    })
    .toContain(`Dossier: Add a dark mode toggle ${marker}`);
  const path = /## Brain (dossiers\/\S+\.md):/.exec(text)?.[1];
  expect(path).toBeDefined();

  const page_ = await mcp(request, "tools/call", { name: "read_brain_page", arguments: { path } });
  expect(page_.result.content![0]!.text).toContain("## Grilling transcript");
});

test("the owner reads a Benchmark task in the Brain browser, and an agent can't find or read it", async ({ page, request }) => {
  const marker = randomUUID();
  const path = `benchmark/tasks/greet-${marker.slice(0, 8)}.md`;
  // The server makes its Brain on first use. The owner writes the task in it and commits it, as for a real Benchmark.
  await page.goto("/brain");
  const brain = process.env.SF_E2E_BRAIN_PATH!;
  mkdirSync(join(brain, "benchmark", "tasks"), { recursive: true });
  writeFileSync(join(brain, path), `# Greet visitors ${marker}\n\n## Hidden tests\n\nThey look for Hello Ada.\n`);
  // The server commits to the same repo meanwhile, so a commit that meets its lock is tried again.
  await expect(() => {
    execFileSync("git", ["add", "--", path], { cwd: brain, stdio: "pipe" });
    execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "A Benchmark task", "--", path], { cwd: brain, stdio: "pipe" });
  }).toPass({ timeout: 10_000 });

  await page.goto("/brain/benchmark/tasks");
  await page.getByRole("link", { name: `Greet visitors ${marker}` }).first().click();
  await expect(page.getByTestId("brain-page")).toContainText("They look for Hello Ada.");

  const found = await mcp(request, "tools/call", { name: "search_brain", arguments: { query: marker } });
  expect(found.result.content![0]!.text).toMatch(/^Nothing in the Brain/);
  for (const spelling of [path, path.replace("benchmark", "Benchmark")]) {
    const read = await mcp(request, "tools/call", { name: "read_brain_page", arguments: { path: spelling } });
    expect(read.result).toEqual({ isError: true, content: [{ type: "text", text: `There is no Brain page at ${spelling}.` }] });
  }
});

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Agents search the Brain through its MCP server at /api/mcp. The canned PM
// grills two rounds and writes the canned spec; approving it writes the Dossier.

async function orderWithDossier(page: Page, request: string) {
  await page.goto("/");
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill("kobikis/example-app");
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  const conversation = page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
  await expect(conversation.first()).toContainText("Grilling round 1");
  await page.getByLabel("Your answer").fill("1 yes, 2 no");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(conversation.nth(2)).toContainText("Grilling round 2");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");
  await page.goto("/inbox");
  const card = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: request });
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveCount(0);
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

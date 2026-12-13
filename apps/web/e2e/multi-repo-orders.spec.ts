import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { inboxRows, openInboxItem } from "./inbox";
import { fillNewOrder } from "./new-order";

// Multi-repo Orders (spec #200, ticket #206): one Order on several Target
// Repos, placed from the New Order dialog or an Assistant suggestion, listed
// under each of its repos in the sidebar and with all of them on the Orders
// page. Every end-to-end test shares one Foreman, so each uses its own repos.

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

function sidebarRepos(page: Page) {
  return page.getByRole("complementary", { name: "Factory" }).getByRole("listitem");
}

function twoRepos() {
  const id = randomUUID().slice(0, 8);
  return { id, api: `kobikis/mr-api-${id}`, web: `kobikis/mr-web-${id}` };
}

test("New Order takes several Target Repos and starts one Order on all of them", async ({ page }) => {
  const { id, api, web } = twoRepos();
  const request = `Add a CSV export ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });

  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await expect(dialog.getByTestId("target-repo-preview-2")).toHaveText(`→ ${web}`);
  await expect(dialog.getByTestId("target-repo-preview")).toHaveText(`→ ${api}`);
  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await page.goto("/");
  await expect(orderCard(page, request)).toHaveCount(1);
  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(`${api}, ${web}`);
  await expect(sidebarRepos(page).filter({ hasText: api })).toBeVisible();
  await expect(sidebarRepos(page).filter({ hasText: web })).toBeVisible();
});

test("an extra Target Repo can be taken out again, and an empty one is left out", async ({ page }) => {
  const { id, api, web } = twoRepos();
  const request = `Rename the export button ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await dialog.getByRole("button", { name: "Remove Target Repo 2" }).click();
  await expect(dialog.getByLabel("Target Repo 2", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();

  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await page.goto("/");
  await expect(orderCard(page, request).getByTestId("target-repo")).toHaveText(api);
});

test("the dialog says why one of several Target Repos is refused", async ({ page }) => {
  const { id, api } = twoRepos();
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request: `Something useful ${id}`, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill("not-a-repo");
  await expect(dialog.getByTestId("target-repo-preview-2")).toContainText("must look like owner/name");

  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(dialog.getByRole("alert")).toContainText("not-a-repo");
  await expect(page).toHaveURL(/\/$/);
});

test("an Assistant suggestion with a repeated repo: becomes one Order on every repo", async ({ page }) => {
  const { id, api, web } = twoRepos();
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  await page.getByLabel("Ask the Assistant").fill(`suggest an Order: Add a CSV export ${id} repo:${api} repo:${web}`);
  await page.getByRole("button", { name: "Ask" }).click();

  await page.goto("/inbox");
  const item = await openInboxItem(page, id);
  await expect(item.getByLabel("Target Repo", { exact: true })).toHaveValue(api);
  await expect(item.getByLabel("Target Repo 2", { exact: true })).toHaveValue(web);
  await item.getByRole("button", { name: "Start Order" }).click();
  await expect(inboxRows(page, id)).toHaveCount(0);

  await page.goto("/");
  await expect(orderCard(page, `Add a CSV export ${id}`)).toHaveCount(1);
  await expect(orderCard(page, `Add a CSV export ${id}`).getByTestId("target-repo")).toHaveText(`${api}, ${web}`);
});

test("the spec Gate of a multi-repo Order shows its merge order, and why each repo is safe on its own", async ({ page }) => {
  const { id, api, web } = twoRepos();
  const request = `Export orders as CSV ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await dialog.getByRole("button", { name: "Start Order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const conversation = page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
  for (const [round, answer] of [[1, "1 yes, 2 yes"], [2, "1 an e2e test"]] as const) {
    await expect(conversation.filter({ hasText: `Grilling round ${round}` })).toHaveCount(1);
    await page.getByLabel("Your answer").fill(answer);
    await page.getByRole("button", { name: "Send answer" }).click();
  }
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  await page.goto("/inbox");
  const item = await openInboxItem(page, request);

  await expect(item.getByTestId("spec-gate-repos")).toHaveText(`Target Repos: ${api}, ${web}`);
  const mergeOrder = item.getByTestId("spec-gate-merge-order");
  await expect(mergeOrder).toContainText(`${api}: its change is backward compatible, so it is safe on its own.`);
  await expect(mergeOrder).toContainText(`${web}: uses ${api}'s change, which is on main by then.`);
});

test("a multi-repo Order's page names each Ticket's repo, and its Integration Branch is one per repo", async ({ page }) => {
  const { id, api, web } = twoRepos();
  const request = `Export orders as CSV ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await dialog.getByRole("button", { name: "Start Order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const orderPage = page.url().split("?")[0]!;
  const conversation = page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
  for (const [round, answer] of [[1, "1 yes, 2 yes"], [2, "1 an e2e test"]] as const) {
    await expect(conversation.filter({ hasText: `Grilling round ${round}` })).toHaveCount(1);
    await page.getByLabel("Your answer").fill(answer);
    await page.getByRole("button", { name: "Send answer" }).click();
  }
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
  await page.goto("/inbox");
  await (await openInboxItem(page, request)).getByRole("button", { name: "Approve" }).click();

  // The canned Tickets: the first in the api, the rest in web, each card named with its repo (the fake tracker numbers them).
  await page.goto(`${orderPage}?tab=tickets`);
  const webTicket = page.getByRole("listitem", { name: new RegExp(`^Ticket #${web}#\\d+$`) }).first();
  await expect(webTicket).toContainText(new RegExp(`^${web}#\\d+`), { timeout: 15_000 });
  await expect(webTicket).toContainText(new RegExp(`Blocked by ${api}#\\d+$`));
  await expect(page.getByTestId("integration-branch-repos")).toHaveText("One in each of its 2 Target Repos, by that name");
  await page.getByRole("tab", { name: /^Runs/ }).click();
  await expect(page.getByRole("list", { name: "Runs" }).getByRole("link", { name: new RegExp(`^Ticket ${api}#\\d+ · `) }).first()).toBeVisible({ timeout: 15_000 });
});

test("a multi-repo Order's page shows each repo's Integration Branch, PR, Checks and merge Gate side by side, and what a waiting Gate waits for", async ({
  page,
  context,
}) => {
  const { id, api, web } = twoRepos();
  const request = `Export orders as CSV ${id}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: api });
  await dialog.getByRole("button", { name: "Add a Target Repo" }).click();
  await dialog.getByLabel("Target Repo 2", { exact: true }).fill(web);
  await dialog.getByRole("button", { name: "Start Order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const orderPage = page.url().split("?")[0]!;
  const conversation = page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author") });
  for (const [round, answer] of [[1, "1 yes, 2 yes"], [2, "1 an e2e test"]] as const) {
    await expect(conversation.filter({ hasText: `Grilling round ${round}` })).toHaveCount(1);
    await page.getByLabel("Your answer").fill(answer);
    await page.getByRole("button", { name: "Send answer" }).click();
  }
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  const inbox = await context.newPage();
  await inbox.goto("/inbox");
  await (await openInboxItem(inbox, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();

  // While the Order builds, each repo has its Integration Branch and its Gate opens after Verifying.
  await page.goto(`${orderPage}?tab=overview`);
  const gates = page.getByRole("list", { name: "Merge Gates" });
  const apiGate = gates.getByRole("listitem", { name: api, exact: true });
  const webGate = gates.getByRole("listitem", { name: web, exact: true });
  await expect(apiGate.getByTestId("repo-gate-state")).toHaveText("Not due yet", { timeout: 15_000 });
  await expect(apiGate).toContainText(/factory\/order-[0-9a-f]+\/integration/);
  await expect(webGate.getByTestId("repo-gate-text")).toHaveText("Opens once the Order passes Verifying.");

  const question = await openInboxItem(inbox, request, { kind: "Question", timeout: 15_000 });
  await question.getByLabel("Your answer").fill("Local storage.");
  await question.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Merge Gate", { timeout: 20_000 });

  // The web Ticket waits for the api Ticket, so the api's Gate opens first and web's waits for it.
  await expect(apiGate.getByTestId("repo-gate-state")).toHaveText("Open");
  await expect(apiGate.getByTestId("repo-gate-pr")).toHaveText(/^PR #\d+$/);
  await expect(apiGate.getByTestId("checks")).toHaveText("No Checks on this repo.");
  await expect(webGate.getByTestId("repo-gate-state")).toHaveText("Waiting");
  await expect(webGate.getByTestId("repo-gate-text")).toHaveText(`Waits for ${api}'s merge and its Checks.`);
  await expect(webGate.getByTestId("repo-gate-pr")).toHaveText("None yet");

  const apiItem = await openInboxItem(inbox, `into ${api}`, { kind: "Merge Gate" });
  await expect(apiItem).toContainText(`Merge it into ${api}'s main`);
  await apiItem.getByRole("button", { name: "Merge" }).click();

  // Once the api merged (its fake repo has no Checks on main), web's Gate opens.
  await expect(apiGate.getByTestId("repo-gate-state")).toHaveText("Merged");
  await expect(webGate.getByTestId("repo-gate-state")).toHaveText("Open", { timeout: 15_000 });
  await expect(webGate.getByTestId("repo-gate-pr")).toHaveText(/^PR #\d+$/);
});

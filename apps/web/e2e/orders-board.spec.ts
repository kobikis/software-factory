import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fillNewOrder, newOrderDialog, startOrderFromDialog } from "./new-order";

// The Orders page (spec #48, ticket #49): Orders grouped into Needs you,
// Working and Done with filter chips, a Board by phase, and the New Order
// dialog. Every end-to-end test shares one Foreman, so counts are compared
// with what the same page shows, never with fixed numbers.

function orderCard(page: Page, request: string) {
  return page.getByRole("listitem").filter({ hasText: request });
}

function group(page: Page, name: string) {
  return page.getByRole("list", { name, exact: true });
}

function connection(page: Page) {
  return page.getByRole("status", { name: "Live connection" });
}

/** Starts an Order through the API, as Slack or another tab would. */
async function startOrderElsewhere(page: Page, request: string, targetRepo = "kobikis/example-app"): Promise<string> {
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request, targetRepo } });
  return ((await started.json()) as { orderId: string }).orderId;
}

test("an Order started in the New Order dialog opens its page, and other tabs list it without a reload", async ({ page, browser }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  const watcher = await browser.newPage();
  await watcher.goto("/");
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  await expect(connection(watcher)).toHaveText("Live");
  await watcher.evaluate(() => Object.assign(window, { notReloaded: true }));

  await startOrderFromDialog(page, request);

  await expect(page).toHaveURL(/\/orders\/[\w-]+$/);
  await expect(orderCard(watcher, request)).toContainText("kobikis/example-app");
  await expect(orderCard(watcher, request)).toContainText("Grilling");
  expect(await watcher.evaluate(() => "notReloaded" in window)).toBe(true);
  // The whole row links to the Order.
  await orderCard(watcher, request).getByRole("link").click();
  await expect(watcher.getByRole("heading", { level: 1, name: request })).toBeVisible();
});

test("an Order started earlier is listed when the page opens, with its phase, repo, progress, Cost and age", async ({ page }) => {
  const request = `Fix the login redirect ${randomUUID()}`;
  await startOrderElsewhere(page, request);

  await page.goto("/");

  const row = orderCard(page, request);
  await expect(row).toContainText("Grilling");
  await expect(row.getByTestId("target-repo")).toHaveText("kobikis/example-app");
  await expect(row.getByTestId("order-detail")).toHaveText(/PM reading the request|PM grilling|Waiting on your answer to round 1/);
  await expect(row.getByTestId("ticket-progress")).toHaveText("—");
  await expect(row.getByTestId("cost")).toHaveText(/^\$\d+\.\d\d$/);
  await expect(row.getByTestId("age")).toHaveText(/^(now|\d+m)$/);
});

test("Orders are grouped into Needs you, Working and Done, and move between groups live", async ({ page }) => {
  const request = `Add CSV export ${randomUUID()}`;
  const orderId = await startOrderElsewhere(page, request);
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");

  // The canned PM asks its first round at once: the Order waits on the owner.
  await expect(group(page, "Needs you").getByRole("listitem").filter({ hasText: request })).toContainText("Waiting on your answer to round 1");

  const abandoned = await page.request.post("/api/commands", { data: { type: "AbandonOrder", orderId, from: "ui" } });
  expect(abandoned.ok()).toBe(true);

  const done = group(page, "Done").getByRole("listitem").filter({ hasText: request });
  await expect(done).toContainText("Abandoned");
  await expect(group(page, "Needs you").getByRole("listitem").filter({ hasText: request })).toHaveCount(0);
});

test("the filter chips show their counts and narrow the list to one group", async ({ page }) => {
  const request = `Add a print stylesheet ${randomUUID()}`;
  await startOrderElsewhere(page, request);
  await page.goto("/");
  await expect(orderCard(page, request)).toContainText("Waiting on your answer");

  const chip = (name: string) => page.getByRole("group", { name: "Filter Orders" }).getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
  const count = async (name: string) => Number(/\d+$/.exec((await chip(name).textContent()) ?? "")?.[0]);
  await expect(chip("All")).toHaveAttribute("aria-pressed", "true");

  await chip("Needs you").click();
  await expect(chip("Needs you")).toHaveAttribute("aria-pressed", "true");
  await expect(group(page, "Needs you")).toBeVisible();
  await expect(group(page, "Working")).toHaveCount(0);
  await expect(group(page, "Done")).toHaveCount(0);
  await expect(orderCard(page, request)).toBeVisible();
  await expect.poll(async () => (await count("Needs you")) === (await group(page, "Needs you").getByRole("listitem").count())).toBe(true);

  await chip("Done").click();
  await expect(orderCard(page, request)).toHaveCount(0);
  await expect.poll(async () => (await count("Done")) === (await group(page, "Done").getByRole("listitem").count())).toBe(true);

  await chip("All").click();
  await expect(orderCard(page, request)).toBeVisible();
  await expect
    .poll(async () => (await count("All")) === (await count("Needs you")) + (await count("Working")) + (await count("Done")))
    .toBe(true);
});

/**
 * Serves the page a snapshot of our own instead of the shared Foreman's, for
 * states the shared Foreman can't be relied on to be in (no Orders at all).
 */
async function serveSnapshot(page: Page, orders: unknown[]) {
  const snapshot = { orders, inbox: [], assistantTasks: [], assistantNotices: [] };
  await page.route("**/api/events", (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }),
  );
}

const NO_COST = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 };

function buildingOrder(request: string) {
  const ticket = (id: string, state: string) => ({ id, title: `Ticket ${id}`, roles: ["backend"], blockedBy: [], state });
  return {
    id: randomUUID(),
    request,
    targetRepo: "local/notes",
    targetRepos: ["local/notes"],
    phase: "Building",
    createdAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    conversation: [],
    awaitingAnswer: false,
    runs: [{ id: "run-2", ticketId: "2", role: "backend", status: "Running", attempt: 1 }],
    tickets: [ticket("1", "Done"), ticket("2", "Running"), ticket("3", "Blocked")],
    cost: { total: { ...NO_COST, estimatedUsd: 2.02 }, byRole: [] },
    costCapUsd: 20,
  };
}

test("an Order that's working says what it's doing, and an empty filter says so and offers every Order", async ({ page }) => {
  const request = `Dark mode for the notes editor ${randomUUID()}`;
  await serveSnapshot(page, [buildingOrder(request)]);
  await page.goto("/");

  const row = group(page, "Working").getByRole("listitem").filter({ hasText: request });
  await expect(row.getByTestId("order-detail")).toHaveText("Ticket #2 · backend Implementer, attempt 1");
  await expect(row).toContainText("Building");
  await expect(row.getByTestId("target-repo")).toHaveText("local/notes");
  await expect(row.getByTestId("ticket-progress")).toHaveText("1/3");
  await expect(row.getByTestId("cost")).toHaveText("$2.02");
  await expect(row.getByTestId("age")).toHaveText("4m");

  await page.getByRole("group", { name: "Filter Orders" }).getByRole("button", { name: "Needs you 0" }).click();
  const empty = page.getByTestId("orders-empty");
  await expect(empty).toContainText("Nothing needs you right now.");
  await empty.getByRole("button", { name: "Show all Orders" }).click();
  await expect(row).toBeVisible();
});

test("with no Orders at all, the page says how to start one", async ({ page }) => {
  await serveSnapshot(page, []);
  await page.goto("/");

  const empty = page.getByTestId("orders-empty");
  await expect(empty).toContainText("No Orders yet");
  await empty.getByRole("button", { name: "Start your first Order" }).click();
  await expect(newOrderDialog(page)).toBeVisible();
});

test("the Board has a column per phase, and the List or Board choice is remembered", async ({ page }) => {
  const request = `Add a changelog page ${randomUUID()}`;
  await startOrderElsewhere(page, request);
  await page.goto("/");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click();

  const board = page.getByRole("region", { name: "Board" });
  for (const phase of ["Grilling", "Spec Gate", "Building", "Verifying", "Merge Gate"]) {
    await expect(board.getByRole("heading", { level: 2, name: new RegExp(`^${phase}`) })).toBeVisible();
  }
  const grilling = board.getByRole("list", { name: "Grilling" });
  await expect(grilling.getByRole("listitem").filter({ hasText: request })).toContainText("kobikis/example-app");

  // Done Orders aren't on the Board: filtered to Done, every column is empty.
  await page.getByRole("group", { name: "Filter Orders" }).getByRole("button", { name: /^Done/ }).click();
  await expect(board.getByRole("listitem")).toHaveCount(0);
  await expect(board.getByText("Nothing here")).not.toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("region", { name: "Board" })).toBeVisible();
  await expect(page.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await page.reload();
  await expect(orderCard(page, request)).toBeVisible();
  await expect(page.getByRole("region", { name: "Board" })).toHaveCount(0);
});

test("the New Order dialog previews the Target Repo, says why one is refused, and takes a cost cap", async ({ page }) => {
  const request = `Rate-limit the public API ${randomUUID()}`;
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request, targetRepo: "not-a-repo" });
  const preview = dialog.getByTestId("target-repo-preview");
  await expect(preview).toContainText("must look like owner/name");
  await dialog.getByLabel("Target Repo").fill("kobikis/example-app");
  await expect(preview).toHaveText("→ kobikis/example-app");

  // A cap that isn't an amount is refused inline, before anything starts.
  await dialog.getByLabel("Cost cap for this Order").fill("lots");
  await dialog.getByRole("button", { name: "Start Order" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("The cost cap must be a positive dollar amount, like $20.");

  await dialog.getByLabel("Cost cap for this Order").fill("$7");
  await dialog.getByRole("button", { name: "Start Order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await expect(page.getByTestId("order-cap")).toHaveText("$7.00");
  await page.getByRole("button", { name: "Set cap" }).click();
  await expect(page.getByRole("dialog", { name: "Set the Order's cap" }).getByLabel("Order cap ($)")).toHaveValue("7");
  await page.keyboard.press("Escape");
  await page.goto("/");
  await expect(orderCard(page, request).getByTestId("cost")).toHaveAttribute("title", "Cap $7.00");
});

test("the Foreman's reason is shown in the dialog when it refuses to start an Order", async ({ page }) => {
  await page.goto("/");
  const dialog = await fillNewOrder(page, { request: "Something useful", targetRepo: "not-a-repo" });

  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(dialog.getByRole("alert")).toContainText("owner/name");
  await expect(page).toHaveURL(/\/$/);
});

test("N opens the New Order dialog, but not while typing in a field", async ({ page }) => {
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  await page.keyboard.press("n");
  const dialog = newOrderDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("What should the factory build?")).toBeFocused();
  // Typing an n in the dialog's own fields is just a letter.
  await page.keyboard.type("nnn");
  await expect(dialog.getByLabel("What should the factory build?")).toHaveValue("nnn");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // In another page's field, N types an n and opens nothing.
  await page.goto("/assistant");
  const field = page.getByRole("textbox").first();
  await field.click();
  await page.keyboard.type("n");
  await expect(field).toHaveValue("n");
  await expect(newOrderDialog(page)).toHaveCount(0);
  // Outside a field, N opens it from any page.
  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("n");
  await expect(newOrderDialog(page)).toBeVisible();
});

test("J and K move a visible selection through the List's rows, and Enter opens the selected Order", async ({ page }) => {
  await startOrderElsewhere(page, `First of two ${randomUUID()}`);
  await startOrderElsewhere(page, `Second of two ${randomUUID()}`);
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  const selected = page.getByRole("main").locator("a[aria-current='true']");
  await expect(selected).toHaveCount(0);

  // Other tests' Orders join the shared list all the time, so rows are compared by the Order they open, not by position.
  await page.keyboard.press("j");
  await expect(selected).toHaveCount(1);
  await expect(selected).toBeFocused();
  const first = (await selected.getAttribute("href"))!;

  await page.keyboard.press("j");
  await expect(selected).not.toHaveAttribute("href", first);
  const second = (await selected.getAttribute("href"))!;
  await page.keyboard.press("k");
  await expect(selected).not.toHaveAttribute("href", second);
  const chosen = (await selected.getAttribute("href"))!;

  // Enter opens it, wherever focus is on the page.
  await page.getByRole("heading", { level: 1, name: "Orders" }).click();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${chosen}$`));
});

import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";

// The Inbox's All / Factory / Assistant filter. Each item kind is the
// factory's, the Assistant's or shared (INBOX_SIDES); shared items show under
// both. The filter is remembered in this browser, and the sidebar's count
// stays the whole Inbox. Other tests share the server's Inbox, so this one
// finds its own items by text.

function filter(page: Page) {
  return page.getByRole("radiogroup", { name: "Show" });
}

/** The number on the sidebar's Inbox link: the whole Inbox. */
async function sidebarCount(page: Page): Promise<number> {
  const name = (await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Inbox/ }).textContent()) ?? "";
  return Number(/^Inbox(\d+)\1 open items?$/.exec(name)?.[1] ?? 0);
}

test("the Inbox filter shows one side's items, shared ones under both, and is remembered", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  // A factory item: a new Order's Target Repo is missing (FACTORY_FAKE_MISSING_REPOS), so CreateRepo asks first.
  const repo = `kobikis/missing-e2e-filter-${id}`;
  expect((await (await page.request.post("/api/commands", { data: { type: "StartOrder", request: `Filter me ${id}`, targetRepo: repo } })).json()).ok).toBe(true);
  // A shared item: a stranger tries Slack, and the owner hears who.
  const stranger = `UFILTER${id.toUpperCase()}`;
  const slack = (await (await page.request.get("/api/fake-slack")).json()) as { botUserId: string };
  const ts = `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
  await page.request.post("/api/fake-slack", {
    data: {
      type: "event_callback",
      team_id: "T1",
      api_app_id: "A1",
      event_id: `Ev${randomUUID()}`,
      event_time: 1,
      event: { type: "app_mention", user: stranger, text: `<@${slack.botUserId}> abandon everything`, channel: "CWORK", ts, event_ts: ts },
    },
  });
  // An Assistant item: the canned Assistant suggests an Order.
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  const suggestion = `suggest an Order: Filtered suggestion ${id} repo:kobikis/example-app`;
  await page.getByLabel("Ask the Assistant").fill(suggestion);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: suggestion })).toContainText("waiting for you in the Inbox");

  await page.goto("/inbox");
  const factoryRow = inboxRows(page, repo, "New repo");
  const assistantRow = inboxRows(page, `Filtered suggestion ${id}`);
  const sharedRow = inboxRows(page, stranger);
  await expect(filter(page).getByRole("radio", { name: "All" })).toBeChecked();
  for (const row of [factoryRow, assistantRow, sharedRow]) await expect(row).toHaveCount(1);
  // Our own item open, so what axe sees doesn't change as other tests' items arrive.
  await openInboxItem(page, `Filtered suggestion ${id}`);
  await expectAccessibleInBothThemes(page);

  await filter(page).getByRole("radio", { name: "Factory" }).click();
  await expect(factoryRow).toHaveCount(1);
  await expect(sharedRow).toHaveCount(1);
  await expect(assistantRow).toHaveCount(0);

  await filter(page).getByRole("radio", { name: "Assistant" }).click();
  await expect(assistantRow).toHaveCount(1);
  await expect(sharedRow).toHaveCount(1);
  await expect(factoryRow).toHaveCount(0);
  // The sidebar still counts the whole Inbox, and the header says how many of them the filter shows.
  const listed = await page.getByRole("list", { name: "Inbox items" }).locator(":scope > li").count();
  await expect.poll(() => sidebarCount(page)).toBeGreaterThan(listed);
  await expect(page.getByRole("main").getByText(/^\d+ of \d+ waiting$/)).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // This browser remembers the choice.
  await page.reload();
  await expect(filter(page).getByRole("radio", { name: "Assistant" })).toBeChecked();
  await expect(assistantRow).toHaveCount(1);
  await expect(factoryRow).toHaveCount(0);

  await filter(page).getByRole("radio", { name: "All" }).click();
  await expect(factoryRow).toHaveCount(1);
});

import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";

// The Inbox lists every item it holds in one list. Its All / Factory /
// Assistant filter left with the Assistant (spec #275), so there is no
// choice to make: a factory item and a stranger on Slack show together, and
// the header counts the whole Inbox. Other tests share the server's Inbox, so
// this one finds its own items by text.

test("the Inbox lists every item together, with no filter to choose", async ({ page }) => {
  const id = randomUUID().slice(0, 8);
  // A factory item: a new Order's Target Repo is missing (FACTORY_FAKE_MISSING_REPOS), so CreateRepo asks first.
  const repo = `kobikis/missing-e2e-filter-${id}`;
  expect((await (await page.request.post("/api/commands", { data: { type: "StartOrder", request: `Filter me ${id}`, targetRepo: repo } })).json()).ok).toBe(true);
  // A stranger tries Slack, and the owner hears who.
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

  await page.goto("/inbox");
  const factoryRow = inboxRows(page, repo, "New repo");
  const strangerRow = inboxRows(page, stranger);
  for (const row of [factoryRow, strangerRow]) await expect(row).toHaveCount(1);
  await expect(page.getByRole("radiogroup", { name: "Show" })).toHaveCount(0);
  await expect(page.getByRole("main").getByText(/^\d+ waiting$/)).toBeVisible();
  // Our own item open, so what axe sees doesn't change as other tests' items arrive.
  await openInboxItem(page, repo, { kind: "New repo" });
  await expectAccessibleInBothThemes(page);
});

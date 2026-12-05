import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// The server's Assistant reads made-up demo data (ASSISTANT_CONNECTORS=demo).
// Its process says so when it starts, and only that word reaches the factory.

function reach(page: Page) {
  return page.getByRole("region", { name: "What the Assistant can do" });
}

test("the Assistant page says Gmail, Calendar and Drive hold demo data", async ({ page }) => {
  await page.goto("/assistant");

  await expect(reach(page)).toContainText("Gmail, Calendar, Drive: demo data");
  await expect(reach(page)).toContainText("Made-up mail, events and files (ASSISTANT_CONNECTORS=demo), read-only.");
  await expect(reach(page)).not.toContainText("not connected");
  await expectAccessibleInBothThemes(page);
});

test("the Assistant page says when Gmail, Calendar and Drive aren't connected, and how to connect them", async ({ page }) => {
  // The shared server's Assistant has demo data, so this serves a snapshot of an Assistant without Google access.
  const snapshot = { orders: [], inbox: [], resolvedInbox: [], assistantTasks: [], assistantNotices: [], assistantConnectors: "not-connected" };
  await page.route("**/api/events", (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }),
  );

  await page.goto("/assistant");

  await expect(reach(page)).toContainText("Gmail, Calendar, Drive: not connected");
  await expect(reach(page)).toContainText("Connect Google for the Assistant on the Connections page (Settings → Connections) to use them.");
  await expectAccessibleInBothThemes(page);
});

import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// Resizing and collapsing the side panels (ticket #56): the app sidebar on
// every page, the Order page's rail and the Assistant's side column. Each
// test starts with fresh storage, so every panel starts at its default.

function sidebar(page: Page) {
  return page.getByRole("complementary", { name: "Factory" });
}

function connection(page: Page) {
  return page.getByRole("status", { name: "Live connection" });
}

async function width(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("not on screen");
  return Math.round(box.width);
}

/** Drags the handle by `dx` pixels with the mouse. */
async function drag(page: Page, handle: Locator, dx: number): Promise<void> {
  const box = await handle.boundingBox();
  if (!box) throw new Error("handle not on screen");
  const x = box.x + box.width / 2;
  // The middle of the part on screen: a side column taller than the window (Schedules, Watches, notices) runs past its bottom.
  const viewport = page.viewportSize();
  const top = Math.max(box.y, 0);
  const bottom = Math.min(box.y + box.height, viewport?.height ?? box.y + box.height);
  const y = (top + bottom) / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
}

/** Runs `steps` with the app's JavaScript blocked (its styles still load): what shows is the server's page and the head scripts. */
async function withoutAppScripts(page: Page, steps: () => Promise<void>): Promise<void> {
  const pattern = "**/_next/static/**";
  await page.route(pattern, (route) => (route.request().resourceType() === "script" ? route.abort() : route.continue()));
  try {
    await steps();
  } finally {
    await page.unroute(pattern);
  }
}

async function startOrder(page: Page, request: string, targetRepo = "kobikis/example-app"): Promise<string> {
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request, targetRepo } });
  const { orderId } = (await started.json()) as { orderId: string };
  return orderId;
}

test.describe("the sidebar", () => {
  test("is resized by dragging its edge, between its limits, and a double-click resets it", async ({ page }) => {
    await page.goto("/");
    await expect(connection(page)).toHaveText("Live");
    const handle = page.getByRole("separator", { name: "Resize the sidebar" });
    await expect(handle).toHaveAttribute("aria-orientation", "vertical");
    await expect(handle).toHaveAttribute("aria-valuemin", "200");
    await expect(handle).toHaveAttribute("aria-valuemax", "360");
    await expect(handle).toHaveAttribute("aria-valuenow", "240");
    expect(await width(sidebar(page))).toBe(240);

    await drag(page, handle, 60);
    await expect(handle).toHaveAttribute("aria-valuenow", "300");
    expect(await width(sidebar(page))).toBe(300);

    await drag(page, handle, 400);
    await expect(handle).toHaveAttribute("aria-valuenow", "360");
    await drag(page, handle, -400);
    await expect(handle).toHaveAttribute("aria-valuenow", "200");
    expect(await width(sidebar(page))).toBe(200);

    await handle.dblclick();
    await expect(handle).toHaveAttribute("aria-valuenow", "240");
    expect(await width(sidebar(page))).toBe(240);
  });

  test("is resized with the arrows on its focused handle, and collapsed and expanded with Enter", async ({ page }) => {
    await page.goto("/");
    await expect(connection(page)).toHaveText("Live");
    const handle = page.getByRole("separator", { name: "Resize the sidebar" });
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", "272");
    await page.keyboard.press("ArrowLeft");
    await expect(handle).toHaveAttribute("aria-valuenow", "256");
    expect(await width(sidebar(page))).toBe(256);

    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Expand the sidebar" })).toBeVisible();
    expect(await width(sidebar(page))).toBe(56);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Collapse the sidebar" })).toBeVisible();
    expect(await width(sidebar(page))).toBe(256);
  });

  test("collapses to an icon rail by its button and by [, keeping the places, the Inbox count, ⌘K and the live dot", async ({ page }) => {
    // An open Inbox item, so the Inbox has a count to show.
    await startOrder(page, `Rail ${randomUUID()}`, `kobikis/missing-e2e-${randomUUID().slice(0, 8)}`);
    await page.goto("/");
    await expect(connection(page)).toHaveText("Live");
    await expect(page.getByTestId("cost-card")).toBeVisible();

    await page.getByRole("button", { name: "Collapse the sidebar" }).click();
    expect(await width(sidebar(page))).toBe(56);
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: "Brain" })).toBeVisible();
    await expect(nav.getByRole("link", { name: /^Inbox\s*\d+ open items?$/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Search or jump to/ })).toBeVisible();
    await expect(connection(page)).toBeVisible();
    await expect(page.getByTestId("cost-card")).toBeHidden();
    await expect(page.getByText("Target Repos")).toBeHidden();
    // The groups stay, named for screen readers, each side's settings in its own.
    await expect(nav.getByRole("group", { name: "Factory" }).getByRole("link", { name: "Factory settings" })).toBeVisible();
    await expect(nav.getByRole("group", { name: "Assistant" }).getByRole("link", { name: "Assistant settings" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "General settings" })).toBeVisible();
    await expectAccessibleInBothThemes(page);

    // The rail's icons say where they go.
    await nav.getByRole("link", { name: "Brain" }).hover();
    await expect(page.getByRole("tooltip")).toContainText("Brain");

    await page.keyboard.press("[");
    await expect(page.getByRole("button", { name: "Collapse the sidebar" })).toBeVisible();
    expect(await width(sidebar(page))).toBe(240);
    await expect(page.getByTestId("cost-card")).toBeVisible();
    await page.keyboard.press("[");
    expect(await width(sidebar(page))).toBe(56);
    await page.getByRole("button", { name: "Expand the sidebar" }).click();
    expect(await width(sidebar(page))).toBe(240);
  });

  test("ignores [ while typing", async ({ page }) => {
    await page.goto("/brain");
    const search = page.getByRole("searchbox", { name: "Search the Brain" });
    await search.press("[");
    await expect(search).toHaveValue("[");
    await expect(page.getByRole("button", { name: "Collapse the sidebar" })).toBeVisible();
    expect(await width(sidebar(page))).toBe(240);
  });

  test("keeps its width and collapsed state across reloads, painted before the page's scripts run", async ({ page }) => {
    await page.goto("/");
    await expect(connection(page)).toHaveText("Live");
    const handle = page.getByRole("separator", { name: "Resize the sidebar" });
    await drag(page, handle, 80);
    await expect(handle).toHaveAttribute("aria-valuenow", "320");

    await page.reload();
    await expect(handle).toHaveAttribute("aria-valuenow", "320");
    expect(await width(sidebar(page))).toBe(320);

    // Without the app's scripts, the server's page and the head script alone draw the saved width: nothing jumps on load.
    await withoutAppScripts(page, async () => {
      await page.reload();
      expect(await width(sidebar(page))).toBe(320);
    });

    await page.reload();
    await expect(connection(page)).toHaveText("Live");
    await page.keyboard.press("[");
    await expect(page.getByRole("button", { name: "Expand the sidebar" })).toBeVisible();
    await withoutAppScripts(page, async () => {
      await page.reload();
      expect(await width(sidebar(page))).toBe(56);
      await expect(sidebar(page).getByText("⌘K")).toBeHidden();
    });

    await page.reload();
    await expect(page.getByRole("button", { name: "Expand the sidebar" })).toBeVisible();
    await expect(handle).toHaveAttribute("aria-valuenow", "320");
    await page.getByRole("button", { name: "Expand the sidebar" }).click();
    expect(await width(sidebar(page))).toBe(320);
  });
});

test.describe("the Order page's rail", () => {
  test("is resized by dragging and with the arrows, collapsed and expanded by its button, ] and Enter, and remembered", async ({ page }) => {
    const request = `Resize the rail ${randomUUID()}`;
    await page.goto(`/orders/${await startOrder(page, request)}`);
    await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
    const rail = page.getByRole("complementary", { name: "What happens next" });
    const handle = page.getByRole("separator", { name: "Resize the side panel" });
    await expect(handle).toHaveAttribute("aria-valuemin", "240");
    await expect(handle).toHaveAttribute("aria-valuemax", "480");
    await expect(handle).toHaveAttribute("aria-valuenow", "320");
    expect(await width(rail)).toBe(320);

    // Its handle is on its left edge: dragging left widens it.
    await drag(page, handle, -60);
    await expect(handle).toHaveAttribute("aria-valuenow", "380");
    expect(await width(rail)).toBe(380);
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    await expect(handle).toHaveAttribute("aria-valuenow", "364");

    await page.keyboard.press("Enter");
    await expect(rail.getByRole("button", { name: "Expand the side panel" })).toBeVisible();
    await expect(rail.getByRole("region", { name: "Waiting on" })).toBeHidden();
    expect(await width(rail)).toBe(40);
    await page.keyboard.press("Enter");
    await expect(rail.getByRole("region", { name: "Waiting on" })).toBeVisible();

    await page.getByRole("main").getByRole("heading", { level: 1 }).click();
    await page.keyboard.press("]");
    await expect(rail.getByRole("button", { name: "Expand the side panel" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
    await expect(rail.getByRole("button", { name: "Expand the side panel" })).toBeVisible();
    expect(await width(rail)).toBe(40);

    await rail.getByRole("button", { name: "Expand the side panel" }).click();
    await expect(rail.getByRole("region", { name: "Waiting on" })).toBeVisible();
    expect(await width(rail)).toBe(364);
    await rail.getByRole("button", { name: "Collapse the side panel" }).click();
    await expect(rail.getByRole("region", { name: "Waiting on" })).toBeHidden();
    await page.keyboard.press("]");
    await expect(rail.getByRole("region", { name: "Waiting on" })).toBeVisible();
  });

  test("still shows an open Inbox item for the Order while collapsed", async ({ page }) => {
    const id = randomUUID().slice(0, 8);
    await page.goto(`/orders/${await startOrder(page, `Signal me ${id}`, `kobikis/missing-e2e-${id}`)}`);
    const rail = page.getByRole("complementary", { name: "What happens next" });
    await expect(rail.getByRole("link", { name: "Open in the Inbox" })).toBeVisible();
    await rail.getByRole("button", { name: "Collapse the side panel" }).click();

    const badge = rail.getByRole("link", { name: /^Needs you: / });
    await expect(badge).toBeVisible();
    await badge.click();
    await expect(page).toHaveURL(/\/inbox\?item=/);
  });

  test("has no serious accessibility violations, expanded or collapsed", async ({ page }) => {
    const id = randomUUID().slice(0, 8);
    await page.goto(`/orders/${await startOrder(page, `Accessible rail ${id}`, `kobikis/missing-e2e-${id}`)}`);
    await expect(page.getByRole("list", { name: "Conversation" })).toBeVisible();
    await expect(connection(page)).toHaveText("Live");
    await expectAccessibleInBothThemes(page);
    await page.getByRole("button", { name: "Collapse the side panel" }).click();
    await page.getByRole("button", { name: "Collapse the sidebar" }).click();
    await expect(page.getByRole("link", { name: /^Needs you: / })).toBeVisible();
    await expectAccessibleInBothThemes(page);
  });
});

test.describe("the Assistant's side column", () => {
  test("is resized, collapsed and expanded by button, ], and the handle, and remembered", async ({ page }) => {
    await page.goto("/assistant");
    await expect(page.getByRole("heading", { level: 1, name: "Assistant" })).toBeVisible();
    const side = page.getByRole("complementary", { name: "Digest and urgent news" });
    const handle = page.getByRole("separator", { name: "Resize the side panel" });
    await expect(handle).toHaveAttribute("aria-valuenow", "320");
    expect(await width(side)).toBe(320);

    await drag(page, handle, -100);
    await expect(handle).toHaveAttribute("aria-valuenow", "420");
    await handle.focus();
    await page.keyboard.press("End");
    await expect(handle).toHaveAttribute("aria-valuenow", "480");
    expect(await width(side)).toBe(480);

    await side.getByRole("button", { name: "Collapse the side panel" }).click();
    await expect(side.getByRole("heading", { name: "Digest and urgent news" })).toBeHidden();
    expect(await width(side)).toBe(40);
    await page.keyboard.press("]");
    await expect(side.getByRole("heading", { name: "Digest and urgent news" })).toBeVisible();
    await page.keyboard.press("]");
    await expect(side.getByRole("heading", { name: "Digest and urgent news" })).toBeHidden();

    await page.reload();
    await expect(side.getByRole("button", { name: "Expand the side panel" })).toBeVisible();
    expect(await width(side)).toBe(40);
    await handle.focus();
    await page.keyboard.press("Enter");
    await expect(side.getByRole("heading", { name: "Digest and urgent news" })).toBeVisible();
    expect(await width(side)).toBe(480);
  });

  test("ignores ] while typing to the Assistant", async ({ page }) => {
    await page.goto("/assistant");
    const box = page.getByRole("textbox", { name: "Ask the Assistant" });
    await box.press("]");
    await expect(box).toHaveValue("]");
    await expect(page.getByRole("button", { name: "Collapse the side panel" })).toBeVisible();
  });

  test("has no serious accessibility violations, collapsed", async ({ page }) => {
    await page.goto("/assistant");
    await expect(connection(page)).toHaveText("Live");
    await page.getByRole("button", { name: "Collapse the side panel" }).click();
    await page.getByRole("button", { name: "Collapse the sidebar" }).click();
    await expect(page.getByRole("button", { name: "Expand the side panel" })).toBeVisible();
    await expectAccessibleInBothThemes(page);
  });
});

test("[ and ] are in the shortcuts overlay", async ({ page }) => {
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  await page.keyboard.press("?");
  const overlay = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(overlay.getByRole("listitem").filter({ hasText: "Collapse or expand the sidebar" })).toContainText("[");
  await expect(overlay.getByRole("region", { name: "An Order" }).getByRole("listitem").filter({ hasText: "side panel" })).toContainText("]");
  await expect(overlay.getByRole("region", { name: "Assistant" }).getByRole("listitem").filter({ hasText: "side panel" })).toContainText("]");
});

test("at phone width nothing resizes: the sidebar is a sheet and the side panels stack as before", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const request = `Phone rail ${randomUUID()}`;
  await page.goto(`/orders/${await startOrder(page, request)}`);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await expect(page.getByRole("separator", { name: /^Resize/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Collapse|Expand) the side panel$/ })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Waiting on" })).toBeVisible();
  // Even a collapsed state saved at desktop width leaves the phone layout alone.
  await page.keyboard.press("]");
  await page.keyboard.press("[");
  await expect(page.getByRole("region", { name: "Waiting on" })).toBeVisible();

  await page.goto("/assistant");
  await expect(page.getByRole("heading", { name: "Digest and urgent news" })).toBeVisible();
  await expect(page.getByRole("separator", { name: /^Resize/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("dialog", { name: "Menu" }).getByTestId("cost-card")).toBeVisible();
});

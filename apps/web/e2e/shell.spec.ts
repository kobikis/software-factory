import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";
import { openInboxItem } from "./inbox";
import { fillNewOrder, startOrderFromDialog } from "./new-order";

// The app shell (spec #48): the sidebar on every page but the login, its live
// Inbox count, Cost card and connection dot, the themes, the phone-width menu,
// the self-hosted fonts and the toasts. Every end-to-end test shares one
// Foreman, so counts are compared with what the same page shows, never with
// fixed numbers.

function sidebarNav(page: Page) {
  return page.getByRole("navigation", { name: "Main" });
}

function connection(page: Page) {
  return page.getByRole("status", { name: "Live connection" });
}

const PLACES = [
  { link: "Inbox", path: "/inbox", heading: "Inbox" },
  { link: "Assistant", path: "/assistant", heading: "Assistant" },
  { link: "Assistant settings", path: "/settings/assistant", heading: "Assistant settings" },
  { link: "Brain", path: "/brain", heading: "Brain" },
  { link: "Factory settings", path: "/settings/factory", heading: "Factory settings" },
  { link: "General settings", path: "/settings", heading: "General settings" },
  { link: "Orders", path: "/", heading: "Orders" },
];

test("every page sits in the shell, whose links all work and mark the page you're on", async ({ page, baseURL }) => {
  await page.goto("/");
  for (const place of PLACES) {
    // The Inbox's link reads its count after its name.
    const link = sidebarNav(page).getByRole("link", place.link === "Inbox" ? { name: /^Inbox/ } : { name: place.link, exact: true });
    await link.click();
    await expect(page).toHaveURL(`${baseURL}${place.path}`);
    await expect(page.getByRole("heading", { level: 1, name: place.heading, exact: true })).toBeVisible();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(sidebarNav(page).locator("[aria-current=page]")).toHaveCount(1);
  }
  await expect(page.getByRole("button", { name: /Search or jump to/ })).toBeVisible();
});

test("the sidebar keeps the factory and the Assistant apart: Inbox, the Factory group, the Assistant group, then General settings", async ({ page }) => {
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  const nav = sidebarNav(page);
  // In this order, top to bottom.
  const names = await nav.getByRole("link").evaluateAll((links) => links.map((link) => link.querySelector("span span")?.textContent));
  expect(names).toEqual(["Inbox", "Orders", "Brain", "Factory settings", "Assistant", "Assistant settings", "General settings"]);

  const factory = nav.getByRole("group", { name: "Factory" });
  await expect(factory.getByRole("link")).toHaveText(["Orders", "Brain", "Factory settings"]);
  const assistant = nav.getByRole("group", { name: "Assistant" });
  await expect(assistant.getByRole("link")).toHaveText(["Assistant", "Assistant settings"]);
  // The Target Repos and the monthly ceiling's meter sit at the bottom, below both groups.
  await expect(nav.getByTestId("cost-card").getByRole("meter", { name: "Share of the monthly ceiling spent" })).toBeVisible();
  await expect(factory.getByTestId("cost-card")).toHaveCount(0);
  await expect(assistant.getByTestId("cost-card")).toHaveCount(0);
  const below = await nav.evaluate((element) => {
    const card = element.querySelector("[data-testid=cost-card]")!;
    const group = [...element.querySelectorAll("[role=group]")].at(-1)!;
    return card.getBoundingClientRect().top >= group.getBoundingClientRect().bottom;
  });
  expect(below).toBe(true);
  // Inbox and General settings belong to neither side.
  await expect(factory.getByRole("link", { name: /Inbox|General settings/ })).toHaveCount(0);
  await expect(assistant.getByRole("link", { name: /Inbox|General settings/ })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

test("an Order's page is in the shell, under Orders", async ({ page }) => {
  const request = `Add a changelog page ${randomUUID()}`;
  await page.goto("/");
  await startOrderFromDialog(page, request);

  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await expect(sidebarNav(page).getByRole("link", { name: "Orders" })).toHaveAttribute("aria-current", "page");
  // The Target Repo is in the sidebar's list.
  await expect(page.getByRole("complementary", { name: "Factory" }).getByRole("listitem").filter({ hasText: "kobikis/example-app" })).toBeVisible();
});

test("the login page has no shell", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/login");
  await expect(page.getByLabel("Owner token")).toBeVisible();
  await expect(sidebarNav(page)).toHaveCount(0);
  await context.close();
});

/** The number on the sidebar's Inbox link (none means 0), and the number of items the Inbox lists. */
async function inboxCounts(page: Page): Promise<{ sidebar: number; listed: number }> {
  const name = (await sidebarNav(page).getByRole("link", { name: /^Inbox/ }).textContent()) ?? "";
  const listed = await page.getByRole("list", { name: "Inbox items" }).locator(":scope > li").count();
  // The link reads "Inbox", the badge's number, then "<n> open items" for screen readers: "Inbox1212 open items".
  return { sidebar: Number(/^Inbox(\d+)\1 open items?$/.exec(name)?.[1] ?? 0), listed };
}

test("the sidebar's Inbox count follows items opening and resolving, without a reload", async ({ page }) => {
  await page.goto("/inbox");
  await expect(connection(page)).toHaveText("Live");
  await page.evaluate(() => Object.assign(window, { notReloaded: true }));
  await expect.poll(async () => {
    const counts = await inboxCounts(page);
    return counts.sidebar === counts.listed;
  }).toBe(true);

  // A missing repo opens a CreateRepo item at once (FACTORY_FAKE_MISSING_REPOS).
  const id = randomUUID().slice(0, 8);
  const repo = `kobikis/missing-e2e-${id}`;
  const started = await page.request.post("/api/commands", { data: { type: "StartOrder", request: `Count me ${id}`, targetRepo: repo } });
  expect((await started.json()).ok).toBe(true);
  const card = page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: `${repo} doesn't exist on GitHub` });
  await expect(card).toHaveCount(1);
  await expect.poll(async () => {
    const counts = await inboxCounts(page);
    return counts.sidebar === counts.listed && counts.sidebar > 0;
  }).toBe(true);

  const item = await openInboxItem(page, `${repo} doesn't exist on GitHub`);
  await item.getByRole("button", { name: "Cancel…" }).click();
  await item.getByRole("form", { name: /^Cancel: / }).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => {
    const counts = await inboxCounts(page);
    return counts.sidebar === counts.listed;
  }).toBe(true);
  expect(await page.evaluate(() => "notReloaded" in window)).toBe(true);
});

test("the Cost card shows the month's Cost against the ceiling, the Runs working and whether new Runs may start", async ({ page }) => {
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  const card = page.getByTestId("cost-card");
  const month = new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(new Date());
  await expect(card).toContainText(`Cost · ${month}`);
  await expect(card.getByTestId("monthly-ceiling")).toHaveText(/^\$\d+\.\d\d$/);
  await expect(card.getByRole("meter", { name: "Share of the monthly ceiling spent" })).toBeVisible();
  await expect(card.getByTestId("runs-working")).toHaveText(/^\d+ Runs? working$/);
  // The e2e server has Coding Hours off and no plan limit.
  await expect(card.getByTestId("new-runs-status")).toHaveText("Runs may start");

  // The month's Cost is the factory's plus the Assistant's, as the board's totals show them.
  const totals = page.getByRole("table", { name: "Cost totals" });
  await expect.poll(async () => {
    const dollars = async (testId: string) => Number(((await page.getByTestId(testId).first().textContent()) ?? "").replace("$", ""));
    const factory = Number((await totals.getByTestId("cost-month-factory").textContent())!.replace("$", ""));
    const assistant = Number((await totals.getByTestId("cost-month-assistant").textContent())!.replace("$", ""));
    return Math.abs((await dollars("month-cost")) - (factory + assistant)) < 0.011;
  }).toBe(true);
});

test("the connection dot shows the stream dropping, and the shell reconnects by itself", async ({ page, context }) => {
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");

  // Every reconnect fails until the route is lifted.
  await page.route("**/api/events", (route) => route.abort());
  await context.setOffline(true);
  await expect(connection(page)).toHaveText("Offline");
  await context.setOffline(false);
  await expect(connection(page)).toHaveText("Reconnecting…");

  await page.unroute("**/api/events");
  await expect(connection(page)).toHaveText("Live", { timeout: 15_000 });
});

async function background(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

const DARK_BACKGROUND = "rgb(10, 10, 11)";
const LIGHT_BACKGROUND = "rgb(250, 250, 251)";

test("the theme follows the system setting, and a chosen theme is remembered over it", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings");
  const theme = page.getByRole("radiogroup", { name: "Theme" });
  await expect(theme.getByRole("radio", { name: "System" })).toBeChecked();
  expect(await background(page)).toBe(DARK_BACKGROUND);
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => background(page)).toBe(LIGHT_BACKGROUND);

  await theme.getByRole("radio", { name: "Dark" }).click();
  await expect(theme.getByRole("radio", { name: "Dark" })).toBeChecked();
  await expect.poll(() => background(page)).toBe(DARK_BACKGROUND);
  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" })).toBeChecked();
  expect(await background(page)).toBe(DARK_BACKGROUND);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Light" }).click();
  await expect.poll(() => background(page)).toBe(LIGHT_BACKGROUND);

  await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "System" }).click();
  await expect.poll(() => background(page)).toBe(DARK_BACKGROUND);
  await page.reload();
  expect(await background(page)).toBe(DARK_BACKGROUND);
});

test("at phone width the sidebar is a menu button that opens it as a sheet", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(sidebarNav(page)).toBeHidden();

  await page.getByRole("button", { name: "Open menu" }).click();
  const sheet = page.getByRole("dialog", { name: "Menu" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Brain" }).click();

  await expect(page).toHaveURL(`${baseURL}/brain`);
  await expect(page.getByRole("heading", { level: 1, name: "Brain" })).toBeVisible();
  await expect(sheet).toBeHidden();
});

test("fonts are served by the factory, never fetched from Google", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family);
  });

  expect(requested.filter((url) => /fonts\.(googleapis|gstatic)\.com/.test(url))).toEqual([]);
  expect(requested.some((url) => new URL(url).pathname.endsWith(".woff2") && url.startsWith(page.url().replace(/\/$/, "")))).toBe(true);
  expect(loaded.length).toBeGreaterThan(0);
});

test("a toast says when a command from the UI worked, and when a new Inbox item opens", async ({ page }) => {
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  const id = randomUUID().slice(0, 8);
  await startOrderFromDialog(page, `Toast me ${id}`, `kobikis/missing-e2e-${id}`);

  await expect(page.getByText("Order started").first()).toBeVisible();
  await expect(page.getByText("New in the Inbox: New repo").first()).toBeVisible();
});

test("a toast says why a command from the UI failed", async ({ page }) => {
  await page.goto("/");
  await expect(connection(page)).toHaveText("Live");
  const dialog = await fillNewOrder(page, { request: "Something useful", targetRepo: "not-a-repo" });
  await dialog.getByRole("button", { name: "Start Order" }).click();

  await expect(page.getByText("Couldn't start the Order")).toBeVisible();
});

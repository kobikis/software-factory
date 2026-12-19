import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";

// The connection cards, each on its own Settings page: Claude for the
// factory on Factory settings, Slack on General settings. The Assistant's
// cards (its model, GitHub for the Assistant, Telegram) moved to kobikis/qbot
// with it. The e2e server runs on the fake Slack, set in its env, so that
// card shows "Set in the env file" with its controls off.

function card(page: Page, title: string) {
  return page.getByRole("main").getByRole("region", { name: title, exact: true });
}

/** The Settings page each card is on. */
const CARD_PAGES: Readonly<Record<string, string>> = {
  "Claude for the factory": "/settings/factory",
  Slack: "/settings",
};

/** The Assistant's cards, which no Settings page shows any more. */
const ASSISTANT_CARDS = ["The Assistant's model", "GitHub for the Assistant", "Telegram", "Google for the Assistant"];

test("each connection's card is on its own Settings page, as the server found it, env values first, and none is the Assistant's", async ({ page }) => {
  for (const [title, path] of Object.entries(CARD_PAGES)) {
    await page.goto(path);
    await expect(card(page, title)).toBeVisible();
    for (const gone of ASSISTANT_CARDS) await expect(card(page, gone)).toHaveCount(0);
    // And on no other Settings page.
    for (const other of new Set(Object.values(CARD_PAGES))) {
      if (other === path) continue;
      await page.goto(other);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(card(page, title)).toHaveCount(0);
    }
  }

  await page.goto("/settings");
  const slack = card(page, "Slack");
  await expect(slack.getByText("Set in the env file", { exact: true })).toBeVisible();
  await expect(slack.getByRole("definition")).toHaveText(["The fake Slack the end-to-end tests use", "CFACTORY", "Olive Owner (UOWNER, SLACK_OWNER_USER_ID in the env file)"]);
  await expect(slack).toContainText("FACTORY_FAKE_SLACK");
  // Nothing to disconnect from the page: the card says to change the env file.
  await expect(slack.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  // The e2e servers keep connection secrets in memory, and each page with cards says what that means.
  await expect(page.getByRole("note", { name: "Where secrets are kept" })).toContainText("won't survive a restart");
});

/** Every button, field and radio in `scope`. */
function controlsIn(scope: Locator): Locator {
  return scope.locator("button, input, select, textarea, [role=radio]");
}

/** What a control looks like: whether its cursor says it's locked, and whether it is drawn on the muted surface rather than its own colour. */
async function lookOf(control: Locator): Promise<{ cursor: string; muted: boolean }> {
  return control.evaluate((element) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--muted)";
    document.body.append(probe);
    const muted = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const style = getComputedStyle(element);
    return { cursor: style.cursor, muted: style.backgroundColor === muted };
  });
}

/** Each control in `scope` is disabled and looks it: not-allowed cursor, and buttons and fields on the muted surface. */
async function expectLocked(scope: Locator, { except }: { readonly except?: string } = {}) {
  const inScope = controlsIn(scope);
  const controls = await (except === undefined ? inScope : inScope.and(scope.page().locator(`:not(${except} *)`))).all();
  for (const control of controls) {
    await expect(control).toBeDisabled();
    const look = await lookOf(control);
    expect(look.cursor).toBe("not-allowed");
    if ((await control.getAttribute("role")) !== "radio") expect(look.muted).toBe(true);
  }
  return controls.length;
}

test("a card set in the env file is read-only and looks it, on every card", async ({ page }) => {
  // Axe in both themes over two Settings pages.
  test.slow();
  const fromEnv: Record<string, unknown>[] = STATES.map((connection) => ({ ...connection, state: "from-env", envVariables: ["SOME_VARIABLE"] }));
  for (const title of ["Claude for the factory", "Slack"]) {
    await openStubbed(page, CARD_PAGES[title]!, snapshot(fromEnv));
    await expect(card(page, title).getByText("Set in the env file", { exact: true })).toBeVisible();
    await expectLocked(card(page, title), { except: "section[aria-label='Slack owner']" });
  }
  // But Slack's owner isn't a secret and goes by its own variable: with no SLACK_OWNER_USER_ID, its section still works.
  await expect(card(page, "Slack").getByRole("region", { name: "Slack owner" }).getByRole("button", { name: "Claim from Slack" })).toBeEnabled();
  await expectAccessibleInBothThemes(page);
});

test("a browser can't set a connection's state: it is no command, only the server's connectors report it", async ({ page }) => {
  const response = await page.request.post("/api/commands", {
    data: { type: "SetConnectionState", name: "slack", state: "connected", details: { workspace: "Forged" } },
  });

  expect(response.status()).toBe(422);
  expect(await response.json()).toEqual({ ok: false, error: "Unknown command." });
  await page.goto("/settings");
  await expect(card(page, "Slack").getByText("Set in the env file", { exact: true })).toBeVisible();
  await expect(card(page, "Slack")).not.toContainText("Forged");
});

/** Every state a card can be in, sent as the event stream's snapshot, then `events` as they happen. */
const STATES = [
  { name: "slack", state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory" } },
  { name: "factory-claude", state: "connected", details: { credential: "api-key", keyCheckedAt: "2026-12-04T09:00:00.000Z", keyWorks: true } },
];

/** What a factory from before the Assistant moved to qbot still lists among its connections, until the Foreman drops them. */
const ASSISTANT_LEFTOVERS = [
  { name: "assistant-model", state: "not-connected", details: { runtime: "canned" } },
  { name: "telegram", state: "connected", details: { bot: "acme_factory_bot", owner: "4242" } },
  { name: "github-assistant", state: "connected", details: { login: "octo-owner", repos: ["octo-org/widgets"], repoCount: 1 } },
];

/** Opens `path` with `body` as its event stream (stubEvents), dropping any stream stubbed for a page before. */
async function openStubbed(page: Page, path: string, body: string) {
  // Off the page first, so its own reconnects can't take the new stream.
  await page.goto("about:blank");
  await page.unroute("**/api/events");
  await stubEvents(page, body);
  await page.goto(path);
}

/** Serves `body` as the event stream once; a reconnect fails, so what the page shows is what that one stream said. */
async function stubEvents(page: Page, body: string) {
  let calls = 0;
  await page.route("**/api/events", (route) => {
    calls += 1;
    return calls === 1 ? route.fulfill({ status: 200, contentType: "text/event-stream", body }) : route.abort();
  });
}

function snapshot(connections: unknown[]): string {
  const data = { orders: [], inbox: [], resolvedInbox: [], connections };
  return `event: snapshot\ndata: ${JSON.stringify(data)}\n\n`;
}

test("each card says its state in words, with its details and what's wrong, and axe is clean in both themes", async ({ page }) => {
  await openStubbed(page, "/settings", snapshot(STATES));
  await expect(card(page, "Slack").getByText("Connected", { exact: true })).toBeVisible();
  await expect(card(page, "Slack").getByRole("definition")).toHaveText(["Acme", "@factory", "#factory"]);
  await expectAccessibleInBothThemes(page);

  await openStubbed(page, "/settings/factory", snapshot(STATES));
  const claude = card(page, "Claude for the factory");
  await expect(claude.getByText("Connected", { exact: true })).toBeVisible();
  await expect(claude.getByRole("definition").first()).toHaveText("An Anthropic API key, kept in the Keychain");
  await expect(claude.getByRole("button", { name: "Check key" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

test("the Assistant's connections, still listed by the Foreman, get no card on any Settings page", async ({ page }) => {
  for (const path of new Set(Object.values(CARD_PAGES))) {
    await openStubbed(page, path, snapshot([...STATES, ...ASSISTANT_LEFTOVERS]));
    await expect(page.getByRole("main").getByRole("region").first()).toBeVisible();
    for (const gone of ASSISTANT_CARDS) await expect(card(page, gone)).toHaveCount(0);
    await expect(page.getByRole("main")).not.toContainText("acme_factory_bot");
    await expect(page.getByRole("main")).not.toContainText("octo-owner");
  }
});

test("a card follows its connection live", async ({ page }) => {
  const notConnected = STATES.map((connection) => ({ name: connection.name, state: "not-connected", details: {} }));
  const changed = { type: "ConnectionChanged", at: new Date().toISOString(), reason: "connected", connection: STATES[0] };
  // The snapshot says Slack isn't connected; the event that follows says it is.
  await openStubbed(page, "/settings", `${snapshot(notConnected)}data: ${JSON.stringify(changed)}\n\n`);

  await expect(card(page, "Slack").getByText("Connected", { exact: true })).toBeVisible();
  await expect(card(page, "Slack")).toContainText("Acme");
});

import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { forTestingFold, openForTesting } from "./for-testing";

// The connection cards, each on its own side's Settings page: Claude for the
// factory on Factory settings; Google, GitHub and the Assistant's model on
// Assistant settings; Slack and Telegram on General settings. The e2e server
// runs on the fake Slack, the Assistant's demo connectors and its canned
// runtime, all set in its env, so those cards show "Set in the env file" with
// their controls off.

function card(page: Page, title: string) {
  return page.getByRole("main").getByRole("region", { name: title, exact: true });
}

/** The Settings page each card is on. */
const CARD_PAGES: Readonly<Record<string, string>> = {
  "Claude for the factory": "/settings/factory",
  "Google for the Assistant": "/settings/assistant",
  "GitHub for the Assistant": "/settings/assistant",
  "The Assistant's model": "/settings/assistant",
  Slack: "/settings",
  Telegram: "/settings",
};

test("each connection's card is on its own side's Settings page, as the server found it, env values first", async ({ page }) => {
  for (const [title, path] of Object.entries(CARD_PAGES)) {
    await page.goto(path);
    await expect(card(page, title)).toBeVisible();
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

  // Telegram isn't set up: the card says what Telegram sees before anything else, then how to connect.
  const telegram = card(page, "Telegram");
  await expect(telegram.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(telegram.getByRole("note", { name: "Telegram privacy" })).toContainText("not end-to-end encrypted");
  await expect(telegram.getByRole("link", { name: "Open @BotFather" })).toHaveAttribute("href", "https://t.me/BotFather");
  await expect(telegram.getByRole("button", { name: "Check token" })).toBeDisabled();
  // The e2e servers keep connection secrets in memory, and each page with cards says what that means.
  await expect(page.getByRole("note", { name: "Where secrets are kept" })).toContainText("won't survive a restart");

  await page.goto("/settings/assistant");
  const google = card(page, "Google for the Assistant");
  await expect(google.getByText("Set in the env file", { exact: true })).toBeVisible();
  await expect(google).toContainText("Made-up mail, calendar and Drive (demo)");
  await expect(google).toContainText("ASSISTANT_CONNECTORS");
  await expect(google.getByRole("button", { name: "Disconnect" })).toHaveCount(0);

  // The same demo gives the Assistant made-up issues and pull requests in place of GitHub.
  const github = card(page, "GitHub for the Assistant");
  await expect(github.getByText("Set in the env file", { exact: true })).toBeVisible();
  await expect(github).toContainText("Made-up issues and pull requests (demo)");
  await expect(github).toContainText("ASSISTANT_CONNECTORS");
  await expect(github.getByRole("button", { name: "Check token" })).toHaveCount(0);

  // The env file leaves the Assistant's model alone, so this card can change it (assistant-restarts.spec.ts).
  const model = card(page, "The Assistant's model");
  await expect(model.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(model).toContainText("Canned answers (no model)");
  // It runs on Canned, so its For testing fold is open and says so.
  await expect(model.getByRole("note", { name: "Canned answers" })).toBeVisible();
  await expect(model.getByRole("radio", { name: /Canned/ })).toHaveAttribute("aria-checked", "true");
  await expect(model.getByRole("button", { name: "Check API key" })).toBeEnabled();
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

test("a card set in the env file is read-only and looks it, on every card, the Assistant's model's controls included", async ({ page }) => {
  // Axe in both themes, twice, over several Settings pages: 20–29 s on CI's two workers before, past 30 s when its shard ran the other connection tests beside it.
  test.slow();
  const fromEnv: Record<string, unknown>[] = STATES.map((connection) => ({ ...connection, state: "from-env", envVariables: ["SOME_VARIABLE"] }));
  // On Claude, so its model and budget show too.
  fromEnv[2] = { ...fromEnv[2], details: { runtime: "agent-sdk", credentials: "claude-token", model: "claude-opus-5-5", taskBudgetUsd: 2 } };
  await openStubbed(page, "/settings/assistant", snapshot(fromEnv));

  const model = card(page, "The Assistant's model");
  await expect(model.getByText("Set in the env file", { exact: true })).toBeVisible();
  for (const control of [
    model.getByRole("radio", { name: /Claude/ }),
    model.getByRole("radio", { name: /Opus 5.5/ }),
    model.getByLabel("Task budget ($)"),
    model.getByLabel("Claude subscription token"),
    model.getByRole("radio", { name: /Anthropic API key/ }),
    model.getByRole("button", { name: "Save and restart the Assistant" }),
    model.getByRole("button", { name: "Check token" }),
  ]) {
    await expect(control).toBeDisabled();
  }
  await expect(model.getByRole("radio", { name: /Opus 5.5/ })).toHaveAttribute("aria-checked", "true");
  expect(await expectLocked(model)).toBeGreaterThanOrEqual(9);
  // The primary button is no longer drawn in the primary colour.
  const save = model.getByRole("button", { name: "Save and restart the Assistant" });
  expect(await save.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
    await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--primary)";
      document.body.append(probe);
      const primary = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return primary;
    }),
  );
  await expectAccessibleInBothThemes(page);
  // Slack's and Google's cards offer nothing to change from the env file: whatever they show is locked too.
  for (const title of ["Google for the Assistant", "GitHub for the Assistant", "Claude for the factory", "Slack"]) {
    if (page.url() !== new URL(CARD_PAGES[title]!, page.url()).href) await openStubbed(page, CARD_PAGES[title]!, snapshot(fromEnv));
    await expect(card(page, title).getByText("Set in the env file", { exact: true })).toBeVisible();
    await expectLocked(card(page, title), { except: "section[aria-label='Slack owner']" });
  }
  // But Slack's owner isn't a secret and goes by its own variable: with no SLACK_OWNER_USER_ID, its section still works.
  await expect(card(page, "Slack").getByRole("region", { name: "Slack owner" }).getByRole("button", { name: "Claim from Slack" })).toBeEnabled();
  await expectAccessibleInBothThemes(page);
});

test("a model or budget the env file sets is read-only on its own and names its variable, while the rest of the card works", async ({ page }) => {
  const states: unknown[] = [...STATES];
  states[2] = {
    name: "assistant-model",
    state: "connected",
    details: { runtime: "agent-sdk", credentials: "claude-token", model: "claude-haiku-5-5", taskBudgetUsd: 1, settingsFromEnv: ["ASSISTANT_MODEL"] },
  };
  await openStubbed(page, "/settings/assistant", snapshot(states));

  const model = card(page, "The Assistant's model");
  await expect(model.getByRole("definition").nth(1)).toHaveText("Haiku 5.5 · up to $1 a Task");
  // The model's own fieldset, inside the card's.
  const picker = model.getByRole("radiogroup", { name: "Model" }).locator("xpath=ancestor::fieldset[1]");
  await expect(picker).toContainText("Set in the env file (ASSISTANT_MODEL)");
  await expectLocked(picker);
  await expect(model.getByRole("radio", { name: /Haiku 5.5/ })).toHaveAttribute("aria-checked", "true");
  await openForTesting(model);
  for (const control of [model.getByRole("radio", { name: /Canned/ }), model.getByLabel("Task budget ($)"), model.getByRole("button", { name: "Save and restart the Assistant" })]) {
    await expect(control).toBeEnabled();
    expect((await lookOf(control)).cursor).not.toBe("not-allowed");
  }
  await expect(model).not.toContainText("ASSISTANT_TASK_BUDGET_USD");
  await expectAccessibleInBothThemes(page);
});

test("on Claude, the Assistant's model card keeps Canned in a closed For testing fold, which opens and picks Canned by keyboard", async ({ page }) => {
  // Axe in both themes, twice: up to 29 s on CI's two workers beside the other connection tests.
  test.slow();
  const states: unknown[] = [...STATES];
  states[2] = { name: "assistant-model", state: "connected", details: { runtime: "agent-sdk", credentials: "api-key", model: "claude-sonnet-5-5", taskBudgetUsd: 1 } };
  await openStubbed(page, "/settings/assistant", snapshot(states));

  const model = card(page, "The Assistant's model");
  const fold = forTestingFold(model);
  await expect(model.getByRole("radiogroup", { name: "Runtime" }).getByRole("radio")).toHaveText([/^Claude/, /^Local \(Ollama\)/]);
  await expect(model.getByRole("radio", { name: /Claude/ })).toHaveAttribute("aria-checked", "true");
  await expect(fold).not.toHaveAttribute("open");
  await expect(model.getByRole("radio", { name: /Canned/ })).toBeHidden();
  await expect(model.getByRole("note", { name: "Canned answers" })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);

  await fold.getByText("For testing", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(fold).toHaveAttribute("open", "");
  await expect(fold).toContainText("Canned: made-up answers, with no model and no cost, for trying the factory and for tests.");
  await page.keyboard.press("Tab");
  await expect(model.getByRole("radio", { name: /Canned/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(model.getByRole("radio", { name: /Canned/ })).toHaveAttribute("aria-checked", "true");
  await expect(model.getByRole("radio", { name: /Claude/ })).toHaveAttribute("aria-checked", "false");
  await expectAccessibleInBothThemes(page);
});

test("on Canned, the Assistant's model card opens its For testing fold and says Canned answers are on", async ({ page }) => {
  await openStubbed(page, "/settings/assistant", snapshot(STATES));

  const model = card(page, "The Assistant's model");
  await expect(model.getByRole("note", { name: "Canned answers" })).toHaveText("Canned answers are on: the Assistant makes up its answers and looks nothing up.");
  await expect(forTestingFold(model)).toHaveAttribute("open", "");
  await expect(model.getByRole("radio", { name: /Canned/ })).toHaveAttribute("aria-checked", "true");
  await expect(model.getByRole("radiogroup", { name: "Runtime" }).getByRole("radio", { checked: true })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

test("Google for the Assistant set in the env file can't be connected, changed or disconnected from the page", async ({ page }) => {
  await page.goto("/settings/assistant");
  const google = card(page, "Google for the Assistant");
  await expect(google.getByText("Set in the env file", { exact: true })).toBeVisible();
  await expect(google.getByRole("button", { name: "Connect Google" })).toHaveCount(0);
  await expect(google.getByLabel("Client ID")).toHaveCount(0);

  for (const [method, path, data] of [
    ["post", "/api/connections/google/start", {}],
    ["put", "/api/connections/google/client", { clientId: "x.apps.googleusercontent.com", clientSecret: "s" }],
    ["delete", "/api/connections/google", undefined],
  ] as const) {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.status()).toBe(409);
    expect((await response.json()).error).toContain("The env file sets Google for the Assistant (ASSISTANT_CONNECTORS)");
  }
});

test("GitHub for the Assistant set in the env file can't be checked, connected or disconnected from the page", async ({ page }) => {
  for (const [method, path, data] of [
    ["post", "/api/connections/github/check", { token: "not-a-token" }],
    ["post", "/api/connections/github", { token: "not-a-token" }],
    ["delete", "/api/connections/github", undefined],
  ] as const) {
    const response = await page.request[method](path, data === undefined ? {} : { data });
    expect(response.status()).toBe(409);
    expect((await response.json()).error).toContain("The env file sets GitHub for the Assistant (ASSISTANT_CONNECTORS)");
  }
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
  {
    name: "google-assistant",
    state: "needs-attention",
    details: { account: "owner@example.com", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], testing: true },
    problem: "Google refused the stored grant. Connect it again.",
  },
  { name: "assistant-model", state: "not-connected", details: { runtime: "canned" } },
  { name: "telegram", state: "connected", details: { bot: "acme_factory_bot", owner: "4242" } },
  {
    name: "github-assistant",
    state: "connected",
    details: { login: "octo-owner", repos: ["octo-org/widgets"], repoCount: 1, permissions: ["metadata", "issues", "pulls", "contents"], missing: ["actions"] },
  },
  { name: "factory-claude", state: "connected", details: { credential: "api-key", keyCheckedAt: "2026-12-04T09:00:00.000Z", keyWorks: true } },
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
  const data = { orders: [], inbox: [], resolvedInbox: [], assistantTasks: [], assistantNotices: [], connections };
  return `event: snapshot\ndata: ${JSON.stringify(data)}\n\n`;
}

test("each card says its state in words, with its details and what's wrong, and axe is clean in both themes", async ({ page }) => {
  await openStubbed(page, "/settings", snapshot(STATES));
  await expect(card(page, "Slack").getByText("Connected", { exact: true })).toBeVisible();
  await expect(card(page, "Slack").getByRole("definition")).toHaveText(["Acme", "@factory", "#factory"]);
  const telegram = card(page, "Telegram");
  await expect(telegram.getByRole("definition")).toHaveText(["@acme_factory_bot", "Telegram user 4242"]);
  await expect(telegram.getByRole("button", { name: "Pair another account" })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  await openStubbed(page, "/settings/assistant", snapshot(STATES));
  const google = card(page, "Google for the Assistant");
  await expect(google.getByText("Needs attention", { exact: true })).toBeVisible();
  await expect(google).toContainText("Google refused the stored grant.");
  await expect(google).toContainText("In Testing: Google ends the grant after 7 days");
  await expect(card(page, "The Assistant's model").getByText("Not connected", { exact: true })).toBeVisible();
  const github = card(page, "GitHub for the Assistant");
  await expect(github.getByRole("definition")).toHaveText(["@octo-owner", "octo-org/widgets", "Read Metadata, Issues, Pull requests and Contents", "Actions"]);
  await expect(github.getByRole("button", { name: "Disconnect" })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  await openStubbed(page, "/settings/factory", snapshot(STATES));
  const claude = card(page, "Claude for the factory");
  await expect(claude.getByText("Connected", { exact: true })).toBeVisible();
  await expect(claude.getByRole("definition").first()).toHaveText("An Anthropic API key, kept in the Keychain");
  await expect(claude.getByRole("button", { name: "Check key" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

test("a card follows its connection live", async ({ page }) => {
  const notConnected = STATES.map((connection) => ({ name: connection.name, state: "not-connected", details: {} }));
  const changed = { type: "ConnectionChanged", at: new Date().toISOString(), reason: "connected", connection: STATES[0] };
  // The snapshot says Slack isn't connected; the event that follows says it is.
  await openStubbed(page, "/settings", `${snapshot(notConnected)}data: ${JSON.stringify(changed)}\n\n`);

  await expect(card(page, "Slack").getByText("Connected", { exact: true })).toBeVisible();
  await expect(card(page, "Slack")).toContainText("Acme");
  await expect(card(page, "Telegram").getByText("Not connected", { exact: true })).toBeVisible();
});

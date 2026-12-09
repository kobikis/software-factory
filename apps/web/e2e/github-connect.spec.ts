import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Connecting GitHub for the Assistant from its card (on Assistant settings). The main
// e2e server gives the Assistant demo connectors, so its GitHub card is
// read-only; these tests run a factory of their own on the fake GitHub
// (FACTORY_FAKE_GITHUB_ASSISTANT=1): the card's check asks it in-process,
// and the Assistant gateway, which holds the token, reads its API on
// loopback (ASSISTANT_GITHUB_API_BASE). The Assistant reaches it only
// through the gateway. No test contacts GitHub.

// Built at run time: no token-shaped text sits in the source. The fake reads a token's kind from its shape.
const TOKEN = ["github_pat_", "11PLANTEDe2e", "x9Kq2Lm0Zt"].join("");
const CLASSIC = ["ghp_", "PLANTEDe2eclassic0123456789"].join("");
const REFUSED = ["github_pat_", "11PLANTEDrefused", "x0123"].join("");
const PLANTED = [TOKEN, CLASSIC, REFUSED];

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({
    FACTORY_FAKE_GITHUB_ASSISTANT: "1",
    ASSISTANT_CONNECTORS: "",
    ASSISTANT_GITHUB_API_BASE: `${url}/api/fake-github/api`,
  }));
});

test.afterAll(() => factory?.stop());

function githubCard(page: Page) {
  return page.getByRole("main").getByRole("region", { name: "GitHub for the Assistant", exact: true });
}

async function openConnections(page: Page) {
  await page.goto(`${factory.url}/settings/assistant`);
  await expect(githubCard(page)).toBeVisible();
}

async function eventSnapshot(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch("/api/events");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    return text;
  });
}

/** Every file under a folder, as one text: the checkpoint, the event log, the Assistant's memory… */
function filesUnder(dir: string): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .map((path) => (statSync(path).isDirectory() ? filesUnder(path) : readFileSync(path).toString("latin1")))
    .join("\n");
}

async function paste(page: Page, token: string) {
  const card = githubCard(page);
  await card.getByLabel("Fine-grained token").fill(token);
  await card.getByRole("button", { name: "Check token" }).click();
}

test("the card walks the owner through a fine-grained token with exactly the permissions asked, and explains each refused token", async ({ page }) => {
  await openConnections(page);
  const card = githubCard(page);
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: "Make a token on GitHub" })).toHaveAttribute("href", "https://github.com/settings/personal-access-tokens/new");
  await expect(card.getByRole("list", { name: "Permissions to set" }).getByRole("listitem")).toHaveText([
    "IssuesRead and write",
    "Pull requestsRead and write",
    "ContentsRead-only",
    "ActionsRead-only",
    "Commit statusesRead-only",
    "MetadataRead-only",
  ]);
  await expect(
    card.getByText("The factory uses this token only for the reads listed above and for comments and issues you approve; give it no more than these permissions."),
  ).toBeVisible();

  for (const [token, problem] of [
    [REFUSED, "GitHub refused this token: it's wrong, expired or revoked. Make a new one and paste it."],
    [CLASSIC, "That's a classic token, which reaches every repo you can. Make a fine-grained token instead, for only the repos the Assistant should read."],
  ] as const) {
    await paste(page, token);
    await expect(card.getByRole("alert")).toHaveText(problem);
    await expect(card.getByRole("button", { name: "Connect GitHub" })).toHaveCount(0);
  }
  await expect(card.getByText("Not connected", { exact: true })).toBeVisible();
  await expectAccessibleInBothThemes(page);
});

test("the owner checks a token, sees whose it is and what it reaches, connects, and the Assistant answers from GitHub", async ({ page }) => {
  await openConnections(page);
  const card = githubCard(page);

  await paste(page, TOKEN);
  const found = card.getByRole("status", { name: "What GitHub says" });
  await expect(found.getByRole("definition")).toHaveText([
    "@octo-owner",
    "octo-org/widgets, octo-org/gadgets",
    "Read Metadata, Issues, Pull requests, Contents, Actions and Commit statuses",
    "octo-org/widgets",
  ]);
  await card.getByRole("button", { name: "Connect GitHub" }).click();

  await expect(card.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(card.getByRole("definition")).toHaveText([
    "@octo-owner",
    "octo-org/widgets, octo-org/gadgets",
    "Read Metadata, Issues, Pull requests, Contents, Actions and Commit statuses",
    "octo-org/widgets",
    // The optional notifications token (github-notifications.spec.ts).
    "Not connected",
  ]);

  // The restarted Assistant searches the fake GitHub through its gateway.
  await page.goto(`${factory.url}/assistant`);
  const question = "look up github: repo:octo-org/widgets is:pr is:open";
  await page.getByLabel("Ask the Assistant").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();
  const tasks = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem");
  await expect(tasks.filter({ hasText: question })).toContainText("PR octo-org/widgets#14 Fix the crash on empty input (open, by sam)", { timeout: 30_000 });
  await expect(tasks.filter({ hasText: question })).toContainText("PR octo-org/widgets#15 Add a dark theme (open, by lee)");

  // The access log names the search, never what it found.
  await page.getByRole("tab", { name: "Activity" }).click();
  const activity = page.getByRole("region", { name: "What the Assistant read" });
  await expect(activity.getByRole("region", { name: `Task: ${question}`, exact: true }).first().getByRole("listitem")).toHaveText([
    /GitHub search “repo:octo-org\/widgets is:pr is:open · limit 5”: 2 results$/,
  ]);

  // It reads a PR's CI too, naming each failed check with its link.
  await page.getByRole("tab", { name: "Chat" }).click();
  const ci = "look up github ci: octo-org/widgets#14";
  await page.getByLabel("Ask the Assistant").fill(ci);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(tasks.filter({ hasText: ci })).toContainText("CI for octo-org/widgets PR #14: failure", { timeout: 30_000 });
  await expect(tasks.filter({ hasText: ci })).toContainText("test https://github.com/octo-org/widgets/runs/202");
  await page.getByRole("tab", { name: "Activity" }).click();
  await expect(activity.getByRole("region", { name: `Task: ${ci}`, exact: true }).first().getByRole("listitem")).toHaveText([/GitHub CI “octo-org\/widgets · PR #14”: 8 results$/]);
});

test("the token is nowhere: not in the page, the event stream, the checkpoint, the event log, the Assistant's memory or the server's log", async ({ page }) => {
  await openConnections(page);
  const html = await page.content();
  const snapshot = await eventSnapshot(page);
  const files = filesUnder(factory.dataDir) + filesUnder(factory.assistantDataDir);
  const log = readFileSync(factory.logFile, "utf8");

  expect(snapshot).toContain('"name":"github-assistant"');
  expect(files).toContain("Fix the crash on empty input");
  // The gateway logs the search by method and path only.
  expect(log).toContain("The Assistant gateway forwarded GET /github/search/issues");
  for (const text of [html, snapshot, files, log, page.url()]) {
    for (const token of PLANTED) expect(text).not.toContain(token);
  }
});

test("Disconnect deletes the token and restarts the Assistant without it, which then says GitHub isn't connected", async ({ page }) => {
  await openConnections(page);
  const card = githubCard(page);
  await card.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect GitHub" }).click();

  await expect(card.getByText("Not connected", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.goto(`${factory.url}/assistant`);
  const question = "look up github: crash is:issue";
  await page.getByLabel("Ask the Assistant").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: question })).toContainText(
    "GitHub isn't connected, so I can't search issues and pull requests.",
    { timeout: 30_000 },
  );
});

import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// GitHub for the Assistant's optional notifications token, from the
// Assistant settings page, on a factory of its own running the fake GitHub
// (FACTORY_FAKE_GITHUB_ASSISTANT=1): the card checks the token in-process,
// and the Assistant gateway, which holds both tokens, reads the fake's
// notifications on loopback. No test contacts GitHub.

// Built at run time: no token-shaped text sits in the source. The fake reads a token's kind from its shape.
const TOKEN = ["github_pat_", "11PLANTEDe2enotify", "x9Kq2Lm0Zt"].join("");
const NOTIFICATIONS = ["ghp_", "PLANTEDe2enotifications", "Zt7Lm0Qw"].join("");
const BROADER = ["ghp_", "PLANTEDe2erepoScope0123456"].join("");
const FINE_GRAINED = ["github_pat_", "11PLANTEDe2esecond", "x0123"].join("");
const PLANTED = [TOKEN, NOTIFICATIONS, BROADER, FINE_GRAINED];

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

async function ask(page: Page, question: string) {
  await page.goto(`${factory.url}/assistant`);
  await page.getByLabel("Ask the Assistant").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();
  // The chat lists Tasks oldest first: the newest asking is the last.
  return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: question }).last();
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

test("once GitHub is connected, the card says notifications aren't, and explains each refused notifications token", async ({ page }) => {
  await openConnections(page);
  const card = githubCard(page);
  await card.getByLabel("Fine-grained token").fill(TOKEN);
  await card.getByRole("button", { name: "Check token" }).click();
  await card.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(card.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });

  const notifications = card.getByRole("region", { name: "GitHub notifications" });
  await expect(card.getByRole("definition").last()).toHaveText("Not connected");
  await expect(notifications).toContainText("GitHub's notifications API takes classic tokens only");
  await expect(notifications.getByRole("link", { name: "Make a classic token on GitHub" })).toHaveAttribute("href", /github\.com\/settings\/tokens\/new\?scopes=notifications/);

  for (const [token, problem] of [
    [FINE_GRAINED, "That's a fine-grained token, and GitHub's notifications API takes classic tokens only. Make a classic token with only the notifications scope."],
    [BROADER, "This token can do more than read notifications (repo). Make a new classic token with only the notifications scope."],
  ] as const) {
    await notifications.getByLabel("Classic token, notifications scope only").fill(token);
    await notifications.getByRole("button", { name: "Check and save" }).click();
    await expect(notifications.getByRole("alert")).toHaveText(problem);
  }
  await expect(card.getByRole("definition").last()).toHaveText("Not connected");
  await expectAccessibleInBothThemes(page);
});

test("the owner adds a notifications token, and the Assistant lists review requests and mentions from GitHub", async ({ page }) => {
  await openConnections(page);
  const card = githubCard(page);
  const notifications = card.getByRole("region", { name: "GitHub notifications" });
  await notifications.getByLabel("Classic token, notifications scope only").fill(NOTIFICATIONS);
  await notifications.getByRole("button", { name: "Check and save" }).click();

  await expect(card.getByRole("definition").last()).toHaveText("Review requests and mentions", { timeout: 30_000 });
  await expect(notifications.getByRole("button", { name: "Remove notifications token" })).toBeVisible();

  const question = "look up github notifications";
  const answer = await ask(page, question);
  await expect(answer).toContainText("Review requested: octo-org/widgets: Fix the crash on empty input https://github.com/octo-org/widgets/pull/14", { timeout: 30_000 });
  await expect(answer).toContainText("Mentioned: octo-org/gadgets: Gadget docs are out of date");

  // The access log names the listing, never what it found.
  await page.getByRole("tab", { name: "Activity" }).click();
  const activity = page.getByRole("region", { name: "What the Assistant read" });
  await expect(activity.getByRole("region", { name: `Task: ${question}`, exact: true }).first().getByRole("listitem")).toHaveText([
    /GitHub notifications “unread · limit 10”: 3 results$/,
  ]);
});

test("neither token is anywhere: not in the page, the event stream, the checkpoint, the event log, the Assistant's memory or the server's log", async ({ page }) => {
  await openConnections(page);
  const html = await page.content();
  const snapshot = await eventSnapshot(page);
  const files = filesUnder(factory.dataDir) + filesUnder(factory.assistantDataDir);
  const log = readFileSync(factory.logFile, "utf8");

  expect(snapshot).toContain('"notifications":true');
  expect(files).toContain("Gadget docs are out of date");
  expect(log).toContain("The Assistant gateway forwarded GET /github/notifications");
  for (const text of [html, snapshot, files, log, page.url()]) {
    for (const token of PLANTED) expect(text).not.toContain(token);
  }
});

test("removing the notifications token leaves GitHub connected, and the Assistant says notifications aren't", async ({ page }) => {
  await openConnections(page);
  const card = githubCard(page);
  await card.getByRole("region", { name: "GitHub notifications" }).getByRole("button", { name: "Remove notifications token" }).click();

  await expect(card.getByRole("definition").last()).toHaveText("Not connected", { timeout: 30_000 });
  await expect(card.getByText("Connected", { exact: true })).toBeVisible();
  await expect(await ask(page, "look up github notifications")).toContainText("GitHub notifications aren't connected, so I can't list your review requests and mentions.", {
    timeout: 30_000,
  });
});

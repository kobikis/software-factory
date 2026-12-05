import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { openInboxItem } from "./inbox";
import { startOwnFactory, type OwnFactory } from "./own-factory";

// Approved GitHub writes (ADR-0015). A factory of its own on the fake GitHub
// (FACTORY_FAKE_GITHUB_ASSISTANT=1), with the Assistant's GitHub token in its
// env (which wins over the card). The canned Assistant proposes a comment
// for "comment on <owner/name>#<number>: <text>" and an issue for "open issue
// on <owner/name>: <title> | <text>"; the owner approves in the Inbox, and
// the factory hands the write to the Assistant gateway, which posts it to the
// fake GitHub. No test contacts GitHub.

// Built at run time: no token-shaped text sits in the source.
const TOKEN = ["github_pat_", "11PLANTEDwrites", "x7Lm2Qz"].join("");

test.describe.configure({ mode: "serial" });

let factory: OwnFactory;

test.beforeAll(async () => {
  test.setTimeout(90_000);
  factory = await startOwnFactory((url) => ({
    FACTORY_FAKE_GITHUB_ASSISTANT: "1",
    ASSISTANT_CONNECTORS: "",
    ASSISTANT_GITHUB_TOKEN: TOKEN,
    ASSISTANT_GITHUB_API_BASE: `${url}/api/fake-github/api`,
  }));
});

test.afterAll(() => factory?.stop());

async function ask(page: Page, text: string) {
  await page.goto(`${factory.url}/assistant`);
  await page.getByLabel("Ask the Assistant").fill(text);
  await page.getByRole("button", { name: "Ask" }).click();
  return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: text });
}

/** Every file under a folder, as one text: the checkpoint, the event log, the Assistant's memory… */
function filesUnder(dir: string): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .map((path) => (statSync(path).isDirectory() ? filesUnder(path) : readFileSync(path).toString("latin1")))
    .join("\n");
}

test("a comment the owner approves in the Inbox is posted to GitHub by the gateway, and the Task links to it", async ({ page }) => {
  const text = "Thanks for the report, the fix is in #14.";
  const task = await ask(page, `comment on octo-org/widgets#12: ${text}`);
  await expect(task).toContainText("Action: Comment on octo-org/widgets#12 (waiting for you in the Inbox)", { timeout: 30_000 });
  // Nothing is posted before the owner approves.
  expect(readFileSync(factory.logFile, "utf8")).not.toContain("made an approved GitHub write");

  await page.goto(`${factory.url}/inbox`);
  const item = await openInboxItem(page, "Comment on octo-org/widgets#12", { kind: "Assistant action" });
  await expect(item).toContainText("The Assistant would comment on a GitHub issue or pull request. Nothing is posted unless you approve");
  const fields = item.getByRole("definition");
  await expect(item.getByRole("term")).toHaveText(["Repo", "Issue or PR"]);
  await expect(fields).toHaveText(["octo-org/widgets", "#12"]);
  await expect(item.getByTestId("github-text")).toHaveText(text);
  await expectAccessibleInBothThemes(page);

  await item.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: "Comment on octo-org/widgets#12" })).toHaveCount(0);

  await page.goto(`${factory.url}/assistant`);
  await expect(task).toContainText("(done)", { timeout: 30_000 });
  await expect(task).toContainText("Posted the comment on octo-org/widgets#12.");
  await expect(task.getByRole("link", { name: "Open it on GitHub" })).toHaveAttribute("href", "https://github.com/octo-org/widgets/issues/12#issuecomment-1");
  // The gateway logs the write by method and path only.
  expect(readFileSync(factory.logFile, "utf8")).toContain(
    "The Assistant gateway made an approved GitHub write: POST /github/repos/octo-org/widgets/issues/12/comments (201)",
  );
});

test("a rejected issue posts nothing", async ({ page }) => {
  const task = await ask(page, "open issue on octo-org/gadgets: Docs say v1 | They should say v2.");
  await expect(task).toContainText("Action: Open an issue on octo-org/gadgets: Docs say v1 (waiting for you in the Inbox)", { timeout: 30_000 });

  await page.goto(`${factory.url}/inbox`);
  const item = await openInboxItem(page, "Open an issue on octo-org/gadgets", { kind: "Assistant action" });
  await expect(item.getByRole("definition")).toHaveText(["octo-org/gadgets", "Docs say v1"]);
  await expect(item.getByTestId("github-text")).toHaveText("They should say v2.");
  await item.getByRole("button", { name: "Reject…" }).click();
  await item.getByRole("form").getByRole("button", { name: "Reject", exact: true }).click();

  await page.goto(`${factory.url}/assistant`);
  await expect(task).toContainText("(rejected)");
  expect(readFileSync(factory.logFile, "utf8")).not.toContain("POST /github/repos/octo-org/gadgets/issues");
});

test("the token is nowhere: not in the page, the checkpoint, the event log, the Assistant's memory or the server's log", async ({ page }) => {
  await page.goto(`${factory.url}/assistant`);
  const html = await page.content();
  const files = filesUnder(factory.dataDir) + filesUnder(factory.assistantDataDir);
  const log = readFileSync(factory.logFile, "utf8");

  expect(files).toContain("issuecomment-1");
  for (const text of [html, files, log, page.url()]) expect(text).not.toContain(TOKEN);
});

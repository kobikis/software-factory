import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory } from "./own-factory";

// The Assistant's Memory, on Assistant settings, with the canned Assistant (its GitHub
// is the made-up demo repo on the main server). Other tests share the main server and
// its Assistant's memory, so the tests there find and forget only their own
// entries; pausing and Forget everything run on a factory of their own.

async function askInChat(page: Page, request: string) {
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText(`Canned research on "${request}"`);
}

function memories(page: Page) {
  return page.getByRole("list", { name: "Memories" }).getByRole("listitem");
}

function summary(page: Page) {
  return page.getByRole("main").getByRole("status", { name: "Memory summary" });
}

/** Memory, from the sidebar's Assistant settings. */
async function openMemory(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Assistant settings" }).click();
  await expect(page).toHaveURL(/\/settings\/assistant$/);
  await expect(page.getByRole("region", { name: "Memory", exact: true })).toBeVisible();
  await expect(summary(page)).toBeVisible();
}

test("the memory route takes JSON only and answers {ok, …} like the activity route, never cached", async ({ page }) => {
  const form = await page.request.post("/api/assistant/memory", { form: { search: "x" } });
  expect(form.status()).toBe(415);
  expect(await form.json()).toEqual({ ok: false, error: "Send JSON." });

  const read = await page.request.post("/api/assistant/memory", { data: { search: randomUUID() } });
  expect(read.headers()["cache-control"]).toBe("no-store");
  expect(await read.json()).toMatchObject({ ok: true, entries: [], total: 0 });
});

test("the owner finds what the Assistant remembers of a Task, sees where it came from, and forgets it", async ({ page }) => {
  const word = randomUUID();
  const plain = `Which TOML parsers does Node have? ${word}`;
  const fromMail = `look up github: login ${word}`;
  await page.goto("/assistant");
  await expect(page.getByTestId("assistant-status")).toHaveText("Live");
  await askInChat(page, plain);
  // A Task of its own: a follow-up in the same chat would carry the first one's words into its answer, and so its memory.
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByLabel("Ask the Assistant").fill(fromMail);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: fromMail })).toContainText("GitHub issues and PRs matching");

  await openMemory(page);
  await page.getByRole("searchbox", { name: "Search memory" }).fill(word);

  await expect(summary(page)).toHaveText(`2 memories match “${word}”.`);
  // Newest first; the one that read GitHub is marked.
  await expect(memories(page).first()).toContainText(fromMail);
  await expect(memories(page).first()).toContainText("from external content");
  const plainRow = memories(page).filter({ hasText: plain });
  await expect(plainRow).toContainText("From a Task asked in the UI");
  await expect(plainRow).toContainText(`Canned research on "${plain}"`);
  await expect(plainRow).not.toContainText("from external content");
  await expectAccessibleInBothThemes(page);

  await plainRow.getByRole("button", { name: /^Forget “.*”…$/ }).click();
  await expect(plainRow.getByRole("group", { name: /^Forget “/ })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await plainRow.getByRole("button", { name: "Forget", exact: true }).click();

  await expect(summary(page)).toHaveText(`1 memory matches “${word}”.`);
  await expect(memories(page).filter({ hasText: plain })).toHaveCount(0);
  // It stays forgotten on the next visit.
  await page.goto("/settings/assistant");
  await page.getByRole("searchbox", { name: "Search memory" }).fill(word);
  await expect(summary(page)).toHaveText(`1 memory matches “${word}”.`);
});

test("the owner pauses memory and makes the Assistant forget everything; the factory keeps none of it", async ({ page }) => {
  test.setTimeout(150_000);
  const factory = await startOwnFactory({});
  try {
    const planted = `planted-memory-${randomUUID()}`;
    mkdirSync(join(factory.assistantDataDir, "memory"), { recursive: true });
    writeFileSync(
      join(factory.assistantDataDir, "memory", "tasks.jsonl"),
      `${JSON.stringify({ taskId: "before", text: "What did my bank write?", at: "2026-11-01T10:00:00.000Z", result: `It said ${planted}.`, external: true })}\n`,
    );
    await page.goto(`${factory.url}/settings/assistant`);
    await expect(memories(page)).toHaveCount(1);
    await expect(memories(page).first()).toContainText(planted);
    await expect(memories(page).first()).toContainText("From Task before");
    await expect(memories(page).first()).toContainText("from external content");

    const pause = page.getByRole("switch", { name: "Pause memory" });
    await expect(pause).toHaveAttribute("aria-checked", "false");
    await pause.click();
    await expect(pause).toHaveAttribute("aria-checked", "true");
    await expect(summary(page)).toHaveText("1 memory. Memory is paused: nothing new is remembered.");

    // A Task asked while paused is answered, and not remembered.
    await page.goto(`${factory.url}/assistant`);
    const whilePaused = `Testing the Assistant ${randomUUID()}`;
    await askInChat(page, whilePaused);
    await openMemory(page);
    await expect(summary(page)).toHaveText("1 memory. Memory is paused: nothing new is remembered.");
    await expect(memories(page).filter({ hasText: whilePaused })).toHaveCount(0);

    await page.getByRole("button", { name: "Forget everything…" }).click();
    const dialog = page.getByRole("dialog", { name: "Forget everything?" });
    const confirm = dialog.getByRole("button", { name: "Forget everything", exact: true });
    await expect(confirm).toBeDisabled();
    await expectAccessibleInBothThemes(page);
    await dialog.getByLabel("Type forget to confirm").fill("forge");
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Type forget to confirm").fill("forget");
    await confirm.click();

    await expect(dialog).toBeHidden();
    await expect(summary(page)).toHaveText("The Assistant remembers nothing yet. Memory is paused: nothing new is remembered.");
    await pause.click();
    await expect(pause).toHaveAttribute("aria-checked", "false");

    // Nothing of what it remembered is in the factory's own folder: its checkpoint, its event log, anything else.
    const stateDir = join(factory.assistantDataDir, "..", "state");
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : [path];
      });
    })(stateDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(readFileSync(file, "utf8"), file).not.toContain(planted);
    expect(files.map((file) => readFileSync(file, "utf8")).join("\n")).toContain("AssistantMemoryChanged");
  } finally {
    factory.stop();
  }
});

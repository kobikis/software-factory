import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory } from "./own-factory";

// The Assistant page's Notes tab, with the canned Assistant's real note store. Other tests share the
// main server's notes, so each test finds only its own by a unique word.

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1d8b1f40000000049454e44ae426082", "hex");
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(61)]);

const notesList = (page: Page) => page.getByRole("list", { name: "Notes" }).getByRole("listitem");
const fileInput = (page: Page) => page.getByLabel("Add images, audio or video (up to 25 MB each)");

test("the owner creates a note with an image and audio, finds it, edits a caption, removes a file and deletes it", async ({ page }) => {
  test.setTimeout(90_000); // a 25 MB file and four axe checks in both themes
  const word = randomUUID();
  const title = `Passport ${word}`;
  await page.goto("/assistant?tab=notes");
  await expect(page.getByRole("tab", { name: "Notes" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tablist", { name: "Assistant sections" }).getByRole("tab")).toHaveText(["Chat", "Activity", "Notes", "To-dos"]);
  await page.getByRole("button", { name: "New note" }).click();
  const form = page.getByRole("form", { name: "New note" });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Text (Markdown; links work)").fill("Renew it at [the office](https://example.com/renew).");
  // The browser refuses what the server would: too large, or an unsupported type.
  await fileInput(page).setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await expect(form.getByRole("alert")).toContainText("notes.pdf is an unsupported type (application/pdf). Accepted types: image/png, image/jpeg");
  await fileInput(page).setInputFiles({ name: "long.mp3", mimeType: "audio/mpeg", buffer: Buffer.alloc(25 * 1024 * 1024 + 1) });
  await expect(form.getByRole("alert")).toHaveText("long.mp3 is too large: an attachment can be at most 25 MB.");
  await fileInput(page).setInputFiles([
    { name: "scan.png", mimeType: "image/png", buffer: PNG },
    { name: "voice.mp3", mimeType: "audio/mpeg", buffer: MP3 },
    { name: "fake.png", mimeType: "image/png", buffer: Buffer.from("not a picture") },
  ]);
  await form.getByLabel("Caption for scan.png").fill("the photo page");
  await form.getByLabel("Caption for voice.mp3").fill("how to renew");
  await expectAccessibleInBothThemes(page);
  await form.getByRole("button", { name: "Save note" }).click();
  const retry = page.getByRole("form", { name: `Edit “${title}”` }); // the zone refused fake.png's contents after saving the note and its other files
  await expect(retry.getByRole("alert")).toHaveText("fake.png isn't a image/png file: its contents don't match that type.");
  await retry.getByRole("button", { name: "Remove fake.png" }).click();
  await retry.getByRole("button", { name: "Save note" }).click();
  const note = page.getByRole("article", { name: title });
  await expect(note.getByRole("heading", { name: title })).toBeFocused();
  await expect(notesList(page).filter({ hasText: title })).toHaveCount(1);
  await expect(note.getByRole("link", { name: "the office" })).toHaveAttribute("href", "https://example.com/renew");
  await expect(note.getByRole("img", { name: "the photo page" })).toBeVisible();
  await expect(note.getByLabel("how to renew")).toHaveJSProperty("tagName", "AUDIO");
  const src = await note.getByLabel("how to renew").getAttribute("src");
  const ranged = await page.request.get(src!, { headers: { Range: "bytes=0-2" } });
  expect(ranged.status()).toBe(206);
  expect(ranged.headers()["content-type"]).toBe("audio/mpeg");
  expect(await ranged.text()).toBe("ID3");
  await expectAccessibleInBothThemes(page);
  await page.reload();
  const search = page.getByRole("searchbox", { name: "Search notes" });
  // A word no note holds matches none, so the list below is the search's, not the newest-first list.
  await search.fill(randomUUID());
  await expect(page.getByRole("status", { name: "Notes summary" })).toHaveText("No notes match.");
  await expect(notesList(page)).toHaveCount(0);
  await search.fill(word);
  await expect(page.getByRole("status", { name: "Notes summary" })).toHaveText("1 note");
  await expect(notesList(page)).toHaveCount(1);
  await expect(notesList(page)).toContainText(title);
  await notesList(page).getByRole("button").click();
  // Choosing a note moves focus to it, so a screen reader announces what opened.
  await expect(note.getByRole("heading", { name: title })).toBeFocused();
  await note.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("form", { name: `Edit “${title}”` });
  await edit.getByLabel("Caption for voice.mp3").fill("renewal steps");
  await edit.getByRole("button", { name: "Remove scan.png" }).click();
  await edit.getByRole("button", { name: "Save note" }).click();
  await expect(note.getByLabel("renewal steps")).toBeVisible();
  await expect(note.getByRole("img")).toHaveCount(0);
  await note.getByRole("button", { name: `Delete “${title}”…` }).click();
  await expect(note.getByRole("group", { name: `Delete “${title}”?` })).toBeFocused(); // not left on <body>
  await expectAccessibleInBothThemes(page);
  await note.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(note).toBeHidden();
  await expect(page.getByRole("button", { name: "New note" })).toBeFocused();
  await expect(notesList(page).filter({ hasText: title })).toHaveCount(0);
});

test("Forget everything leaves the owner's notes in place", async ({ page }) => {
  test.setTimeout(150_000);
  const factory = await startOwnFactory({});
  try {
    mkdirSync(join(factory.assistantDataDir, "memory"), { recursive: true });
    writeFileSync(join(factory.assistantDataDir, "memory", "tasks.jsonl"), `${JSON.stringify({ taskId: "t", text: "Hi", at: "2026-11-01T10:00:00.000Z", result: "Hello." })}\n`);
    const created = await page.request.post(`${factory.url}/api/assistant/notes`, { data: { title: "Keep me", body: "Mine." } });
    expect(await created.json()).toMatchObject({ ok: true, note: { title: "Keep me" } });
    await page.goto(`${factory.url}/settings/assistant`);
    await page.getByRole("button", { name: "Forget everything…" }).click();
    const dialog = page.getByRole("dialog", { name: "Forget everything?" });
    await dialog.getByLabel("Type forget to confirm").fill("forget");
    await dialog.getByRole("button", { name: "Forget everything", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.goto(`${factory.url}/assistant?tab=notes`);
    await expect(notesList(page)).toHaveCount(1);
    await expect(notesList(page)).toContainText("Keep me");
  } finally {
    factory.stop();
  }
});

test("after Forget everything and with memory paused, a new Task still recalls the owner's note with the canned cue, and Activity logs the Note recall", async ({ page }) => {
  test.setTimeout(150_000);
  const factory = await startOwnFactory({});
  try {
    const word = randomUUID();
    mkdirSync(join(factory.assistantDataDir, "memory"), { recursive: true });
    writeFileSync(join(factory.assistantDataDir, "memory", "tasks.jsonl"), `${JSON.stringify({ taskId: "t", text: "Where's the spare key?", at: "2026-11-01T10:00:00.000Z", result: "Under the pot." })}\n`);
    const created = await page.request.post(`${factory.url}/api/assistant/notes`, { data: { title: `Spare key ${word}`, body: "Under the blue pot by the door." } });
    expect(await created.json()).toMatchObject({ ok: true, note: { title: `Spare key ${word}` } });

    // Wipe the Assistant's memory, then pause it.
    await page.goto(`${factory.url}/settings/assistant`);
    await page.getByRole("button", { name: "Forget everything…" }).click();
    const dialog = page.getByRole("dialog", { name: "Forget everything?" });
    await dialog.getByLabel("Type forget to confirm").fill("forget");
    await dialog.getByRole("button", { name: "Forget everything", exact: true }).click();
    await expect(dialog).toBeHidden();
    const pause = page.getByRole("switch", { name: "Pause memory" });
    await pause.click();
    await expect(pause).toHaveAttribute("aria-checked", "true");
    const memorySummary = page.getByRole("main").getByRole("status", { name: "Memory summary" });
    await expect(memorySummary).toHaveText("The Assistant remembers nothing yet. Memory is paused: nothing new is remembered.");

    // A new Task still finds the note: notes aren't memory.
    const request = `recall notes: ${word}`;
    await page.goto(`${factory.url}/assistant`);
    await page.getByLabel("Ask the Assistant").fill(request);
    await page.getByRole("button", { name: "Ask" }).click();
    const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
    await expect(task).toContainText(`Your notes matching "${word}" (1):`);
    await expect(task).toContainText(`Spare key ${word}`);
    await expect(task).toContainText("Under the blue pot by the door.");

    // Through the access-logged path: Activity shows the Note recall, not what the note holds.
    await task.getByRole("link", { name: "What it looked up" }).click();
    const activity = page.getByRole("region", { name: "What the Assistant read" });
    const lookups = activity.getByRole("region", { name: `Task: ${request}`, exact: true }).getByRole("listitem");
    await expect(lookups).toHaveText([new RegExp(`Note recall “${word}”: 1 result$`)]);
    await expect(activity).not.toContainText("blue pot");

    // And the Task asked while paused isn't remembered.
    await page.goto(`${factory.url}/settings/assistant`);
    await expect(memorySummary).toHaveText("The Assistant remembers nothing yet. Memory is paused: nothing new is remembered.");
  } finally {
    factory.stop();
  }
});

test("the Notes tab says when the Assistant isn't running, as the memory review does, and keeps its controls", async ({ page }) => {
  // What the notes route answers when the Assistant's process can't be asked.
  const down = (route: Route) => route.fulfill({ status: 503, json: { ok: false, error: "The Assistant has been stopped." } });
  await page.route("**/api/assistant/notes/search", down);
  await page.goto("/assistant?tab=notes");
  const notes = page.getByRole("region", { name: "Your notes" });
  await expect(notes.getByRole("alert")).toHaveText("Couldn't read the Assistant's notes: The Assistant has been stopped.");
  await expectAccessibleInBothThemes(page);
  // The search box, New note and an open form stay, so the owner can try again without losing what they typed.
  await page.getByRole("button", { name: "New note" }).click();
  const form = page.getByRole("form", { name: "New note" });
  await form.getByLabel("Title").fill("Half typed");
  await page.unroute("**/api/assistant/notes/search", down);
  await notes.getByRole("searchbox", { name: "Search notes" }).fill(randomUUID());
  await expect(notes.getByRole("status", { name: "Notes summary" })).toHaveText("No notes match.");
  await expect(notes.getByRole("alert")).toHaveCount(0);
  await expect(form.getByLabel("Title")).toHaveValue("Half typed");
});

test("a Task asked with the canned `recall notes:` cue finds the owner's note, and Activity shows the lookup without the note", async ({ page }) => {
  const word = randomUUID();
  const created = await page.request.post("/api/assistant/notes", { data: { title: `Gate code ${word}`, body: "It's 4512, then the hash key." } });
  const { note } = (await created.json()) as { note: { id: string } };
  const attached = await page.request.post(`/api/assistant/notes/${note.id}/attachments`, {
    multipart: { file: { name: "keypad.png", mimeType: "image/png", buffer: PNG }, caption: "the keypad" },
  });
  expect(attached.ok()).toBe(true);

  const request = `recall notes: ${word}`;
  await page.goto("/assistant");
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText(`Your notes matching "${word}" (1):`);
  await expect(task).toContainText(`Gate code ${word}`);
  await expect(task).toContainText("It's 4512, then the hash key.");
  await expect(task).toContainText("Attachments: keypad.png (image, the keypad)");

  await task.getByRole("link", { name: "What it looked up" }).click();
  const activity = page.getByRole("region", { name: "What the Assistant read" });
  const lookups = activity.getByRole("region", { name: `Task: ${request}`, exact: true }).getByRole("listitem");
  await expect(lookups).toHaveText([new RegExp(`Note recall “${word}”: 1 result$`)]);
  // The query and the count only: nothing the note holds.
  await expect(activity).not.toContainText("4512");
  await expect(activity).not.toContainText("keypad");
});

test("a Task asked with the canned `note_recall:` cue finds a note holding links, answers with them as links, and Activity logs the Note recall", async ({ page }) => {
  const word = randomUUID();
  const body = `The menu is at [Luigi's menu](https://example.com/menu/${word}), and bookings at https://example.com/book/${word}`;
  const created = await page.request.post("/api/assistant/notes", { data: { title: `Lunch place ${word}`, body } });
  expect(created.ok()).toBe(true);

  const request = `note_recall: lunch ${word}`; // the tool's own name works as the cue too
  await page.goto("/assistant");
  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText(`Your notes matching "lunch ${word}" (1):`);
  await expect(task).toContainText(`Lunch place ${word}`);
  await expect(task).toContainText("The menu is at Luigi's menu, and bookings at");
  // The note's links come through as links the owner can follow: its Markdown one and its bare one.
  const answer = task.getByTestId("assistant-answer");
  await expect(answer.getByRole("link", { name: "Luigi's menu" })).toHaveAttribute("href", `https://example.com/menu/${word}`);
  await expect(answer.getByRole("link", { name: `https://example.com/book/${word}` })).toHaveAttribute("href", `https://example.com/book/${word}`);

  await task.getByRole("link", { name: "What it looked up" }).click();
  const activity = page.getByRole("region", { name: "What the Assistant read" });
  const lookups = activity.getByRole("region", { name: `Task: ${request}`, exact: true }).getByRole("listitem");
  await expect(lookups).toHaveText([new RegExp(`Note recall “lunch ${word}”: 1 result$`)]);
  await expect(activity).not.toContainText("example.com");
});

test("a Task asked with the canned `recall notes:` cue sees a note's latest title, text and files after an edit, and no longer finds it once deleted", async ({ page }) => {
  const word = randomUUID();
  const ask = async (request: string) => {
    await page.goto("/assistant");
    await page.getByLabel("Ask the Assistant").fill(request);
    await page.getByRole("button", { name: "Ask" }).click();
    return page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  };
  // Through the access-logged path: the Task's Activity shows the Note recall and its count, not what the note holds.
  const expectLogged = async (task: Locator, request: string, found: string) => {
    await task.getByRole("link", { name: "What it looked up" }).click();
    const activity = page.getByRole("region", { name: "What the Assistant read" });
    await expect(activity.getByRole("region", { name: `Task: ${request}`, exact: true }).getByRole("listitem")).toHaveText([new RegExp(`Note recall “${word}”: ${found}$`)]);
    await expect(activity).not.toContainText("9876");
  };
  const created = await page.request.post("/api/assistant/notes", { data: { title: `Bike lock ${word}`, body: "The code is 1234." } });
  const { note } = (await created.json()) as { note: { id: string } };
  const old = await page.request.post(`/api/assistant/notes/${note.id}/attachments`, {
    multipart: { file: { name: "old-lock.png", mimeType: "image/png", buffer: PNG }, caption: "the old lock" },
  });
  const { note: withOld } = (await old.json()) as { note: { attachments: { id: string }[] } };

  // Edit everything a recall answers with: the title, the text and the files (one removed, one added, a caption changed).
  const edited = await page.request.patch(`/api/assistant/notes/${note.id}`, { data: { title: `Shed lock ${word}`, body: "The code is now 9876." } });
  expect(edited.ok()).toBe(true);
  const added = await page.request.post(`/api/assistant/notes/${note.id}/attachments`, {
    multipart: { file: { name: "new-lock.png", mimeType: "image/png", buffer: PNG }, caption: "the new lock" },
  });
  const { note: withNew } = (await added.json()) as { note: { attachments: { id: string; name: string }[] } };
  const removed = await page.request.delete(`/api/assistant/notes/${note.id}/attachments/${withOld.attachments[0]!.id}`);
  expect(removed.ok()).toBe(true);
  const newId = withNew.attachments.find((attachment) => attachment.name === "new-lock.png")!.id;
  const recaptioned = await page.request.patch(`/api/assistant/notes/${note.id}`, { data: { captions: { [newId]: "the shed's new lock" } } });
  expect(recaptioned.ok()).toBe(true);

  const afterEdit = `recall notes: ${word}`;
  const task = await ask(afterEdit);
  await expect(task).toContainText(`Your notes matching "${word}" (1):`);
  await expect(task).toContainText(`Shed lock ${word}`);
  await expect(task).toContainText("The code is now 9876.");
  await expect(task).toContainText("Attachments: new-lock.png (image, the shed's new lock)");
  await expect(task).not.toContainText("Bike lock");
  await expect(task).not.toContainText("1234");
  await expect(task).not.toContainText("old-lock.png");
  await expectLogged(task, afterEdit, "1 result");

  // Once deleted, a new Task no longer finds it.
  const deleted = await page.request.delete(`/api/assistant/notes/${note.id}`);
  expect(deleted.ok()).toBe(true);
  const afterDelete = `note_recall: ${word}`;
  const gone = await ask(afterDelete);
  await expect(gone).toContainText(`Your notes matching "${word}": none.`);
  await expect(gone).not.toContainText("Shed lock");

  await expectLogged(gone, afterDelete, "no results");
});

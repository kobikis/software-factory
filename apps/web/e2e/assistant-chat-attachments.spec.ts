import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectAccessibleInBothThemes } from "./axe";

// The server runs the Assistant in its own process with the canned runtime,
// whose answer ends by naming the files that reached it.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

test("the owner attaches an image with the paperclip, sends it, and sees its name in the chat", async ({ page }) => {
  const request = `What is on this boiler? ${randomUUID()}`;
  await page.goto("/assistant");

  // The paperclip is a labelled button the keyboard reaches.
  const paperclip = page.getByRole("button", { name: "Attach files" });
  await paperclip.focus();
  await expect(paperclip).toBeFocused();
  const chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (await chooser).setFiles({ name: "boiler.png", mimeType: "image/png", buffer: PNG });

  const attached = page.getByRole("list", { name: "Files for the next message" });
  await expect(attached).toContainText("boiler.png");
  await expectAccessibleInBothThemes(page);

  await page.getByLabel("Ask the Assistant").fill(request);
  await page.getByRole("button", { name: "Ask" }).click();

  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task.getByRole("list", { name: "Attached files" })).toHaveText("boiler.png");
  await expect(task).toContainText("Attachments received: boiler.png (image, 12 bytes).");
  await expect(attached).toHaveCount(0);
  await expectAccessibleInBothThemes(page);
});

test("the chat refuses a file over 25 MB or of a type it doesn't take, before sending", async ({ page }) => {
  await page.goto("/assistant");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles([
    { name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") },
    { name: "long.mp3", mimeType: "audio/mpeg", buffer: Buffer.alloc(25 * 1024 * 1024 + 1) },
  ]);

  const alert = page.getByRole("form", { name: "New Assistant Task" }).getByRole("alert");
  await expect(alert).toContainText("notes.pdf is an unsupported type (application/pdf).");
  await expect(alert).toContainText("long.mp3 is too large: an attachment can be at most 25 MB.");
  await expect(page.getByRole("list", { name: "Files for the next message" })).toHaveCount(0);
});

test("a message with no words and only an audio file gets the can't-listen reply and starts no Task", async ({ page }) => {
  await page.goto("/assistant");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  const memo = `memo-${randomUUID()}.ogg`;
  await (await chooser).setFiles({ name: memo, mimeType: "audio/ogg", buffer: Buffer.from("OggS\0\u0002") });
  await expect(page.getByRole("status").filter({ hasText: `Attached ${memo}.` })).toBeAttached();
  await page.getByRole("button", { name: "Ask" }).click();

  await expect(page.getByRole("form", { name: "New Assistant Task" }).getByRole("alert")).toHaveText("I can't listen to audio yet, so send it as text, or save it with `note`.");
  await expect(page.getByRole("list", { name: "Assistant Tasks" }).getByText(memo)).toHaveCount(0);
});

test("a file just under 25 MB reaches the Assistant through the login proxy, as base64 in the command", async ({ page }) => {
  await page.goto("/assistant");
  const request = `How big is this? ${randomUUID()}`;
  const big = Buffer.alloc(25 * 1024 * 1024 - 1);
  PNG.copy(big);

  const response = await page.request.post("/api/commands", {
    data: { type: "StartAssistantTask", text: request, from: "ui", attachments: [{ name: "big.png", mimeType: "image/png", data: big.toString("base64") }] },
  });

  expect(await response.json()).toMatchObject({ ok: true });
  const task = page.getByRole("list", { name: "Assistant Tasks" }).getByRole("listitem").filter({ hasText: request });
  await expect(task).toContainText(`Attachments received: big.png (image, ${big.length} bytes).`);
});

test("the chat refuses files that are each under 25 MB but over it together", async ({ page }) => {
  await page.goto("/assistant");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  const png = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.alloc(13 * 1024 * 1024)]) });
  await (await chooser).setFiles([png("first.png"), png("second.png")]);

  await expect(page.getByRole("list", { name: "Files for the next message" })).toHaveText("first.png");
  await expect(page.getByRole("form", { name: "New Assistant Task" }).getByRole("alert")).toHaveText("The files on one message can be at most 25 MB together.");
});

test("removing a file says so and puts focus back on the paperclip", async ({ page }) => {
  await page.goto("/assistant");
  const paperclip = page.getByRole("button", { name: "Attach files" });
  const chooser = page.waitForEvent("filechooser");
  await paperclip.click();
  await (await chooser).setFiles({ name: "boiler.png", mimeType: "image/png", buffer: PNG });

  await page.getByRole("button", { name: "Remove boiler.png" }).click();

  await expect(page.getByRole("list", { name: "Files for the next message" })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Removed boiler.png." })).toBeAttached();
  await expect(paperclip).toBeFocused();
});

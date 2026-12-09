import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { forTestingFold, openForTesting } from "./for-testing";
import { startOwnFactory } from "./own-factory";

// Factory settings → Agents (README "Agents"): pretend or real agents and the sandbox image, saved as
// Settings and used from the next start. Docker is always a fake here (FACTORY_FAKE_DOCKER), and
// the always-on service too (FACTORY_FAKE_SERVICE): no test runs docker or restarts anything.

const agents = (page: Page) => page.getByRole("region", { name: "Agents", exact: true });

// The e2e servers always run pretend agents, so the For testing fold starts open here; with real agents saved and
// running it starts closed, which agents-section.test.ts checks (real agents would need Docker and GitHub).
test("with pretend agents on, the For testing fold starts open and says so; it works by keyboard, and real agents picked in it get today's checks", async ({ page }) => {
  await page.goto("/settings/factory");
  const section = agents(page);
  const fold = forTestingFold(section);
  await expect(section.getByText("Pretend agents: free, made-up work, for trying the factory and for tests", { exact: true })).toBeVisible();
  await expect(section.getByRole("note", { name: "Pretend agents" })).toHaveText("Pretend agents are on: Orders get made-up work.");
  await expect(fold).toHaveAttribute("open", "");
  await expect(section.getByRole("radio", { name: /Pretend agents/ })).toBeChecked();
  await expectAccessibleInBothThemes(page);

  // Closed and opened again from the keyboard.
  await fold.getByText("For testing", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(fold).not.toHaveAttribute("open");
  await expect(section.getByRole("radio", { name: /Real agents/ })).toBeHidden();
  await expect(section.getByRole("note", { name: "Pretend agents" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await fold.getByText("For testing", { exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(fold).toHaveAttribute("open", "");

  // Into the fold with Tab, real agents with an arrow key, then Save: the same confirmation and checks as ever.
  await page.keyboard.press("Tab");
  await expect(section.getByRole("radio", { name: /Pretend agents/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(section.getByRole("radio", { name: /Real agents/ })).toBeChecked();
  await section.getByRole("button", { name: "Save agent settings" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Switch to real agents?" });
  await expect(dialog.getByRole("list", { name: "What real agents need" })).toContainText("Docker isn't running. Start Docker Desktop.");
  await expect(dialog.getByRole("button", { name: "Switch to real agents" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(section.getByRole("status", { name: "Restart needed" })).toHaveCount(0);
});

test("switching to real agents is refused while what they need is missing", async ({ page }) => {
  await page.goto("/settings/factory");
  const section = agents(page);
  await openForTesting(section);
  await expect(section.getByRole("radio", { name: /Pretend agents/ })).toBeChecked();
  await expect(section.getByLabel("Sandbox image")).toHaveValue("software-factory-sandbox");

  await section.getByRole("radio", { name: /Real agents/ }).check();
  await section.getByRole("button", { name: "Save agent settings" }).click();

  const dialog = page.getByRole("dialog", { name: "Switch to real agents?" });
  const needs = dialog.getByRole("list", { name: "What real agents need" });
  await expect(needs).toContainText("Docker isn't running. Start Docker Desktop.");
  await expect(needs).toContainText("Can't look for the sandbox image software-factory-sandbox until Docker is running.");
  await expect(needs).toContainText("gh auth status");
  await expect(dialog.getByRole("alert")).toContainText("Real agents aren't ready");
  await expect(dialog.getByRole("button", { name: "Switch to real agents" })).toBeDisabled();
  await expectAccessibleInBothThemes(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Nothing was saved, and the server refuses it too without the owner's override.
  const refused = await page.request.put("/api/agent-mode", { data: { agentMode: "real" } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain("Docker isn't running");
  await expect(section.getByRole("status", { name: "Restart needed" })).toHaveCount(0);
  // The generic command route can't skip the checks.
  const bypass = await page.request.post("/api/commands", { data: { type: "UpdateSettings", settings: { agentMode: "real" }, from: "ui" } });
  expect(bypass.status()).toBe(403);
});

test("values the env file sets are read-only", async ({ page }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_AGENT_RUNNER: "canned", FACTORY_SANDBOX_IMAGE: "env-image:1" });
  try {
    await page.goto(`${factory.url}/settings/factory`);
    const section = agents(page);
    // Pretend agents from the env file: the fold is open, saying so, with the choice off.
    await expect(forTestingFold(section)).toHaveAttribute("open", "");
    await expect(section.getByRole("note", { name: "Pretend agents" })).toHaveText("Pretend agents are on: Orders get made-up work.");
    await expect(section.getByRole("radio", { name: /Pretend agents/ })).toBeChecked();
    await expect(section.getByRole("radio", { name: /Real agents/ })).toBeDisabled();
    await expect(section.getByLabel("Sandbox image")).toHaveValue("env-image:1");
    await expect(section.getByLabel("Sandbox image")).toBeDisabled();
    await expect(section.getByText("Set in the env file", { exact: true })).toHaveCount(2);
    await expect(section.getByRole("button", { name: "Save agent settings" })).toBeDisabled();
    await expectAccessibleInBothThemes(page);
  } finally {
    factory.stop();
  }
});

test("saving real agents anyway asks for a restart, which only the always-on service can do itself", async ({ page }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_DOCKER: "no-image", ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: "" });
  try {
    await page.goto(`${factory.url}/settings/factory`);
    const section = agents(page);
    await openForTesting(section);
    await section.getByRole("radio", { name: /Real agents/ }).check();
    await section.getByRole("button", { name: "Save agent settings" }).click();

    const dialog = page.getByRole("dialog", { name: "Switch to real agents?" });
    const needs = dialog.getByRole("list", { name: "What real agents need" });
    await expect(needs).toContainText("Docker is running.");
    await expect(needs).toContainText("The sandbox image software-factory-sandbox isn't built. Run make image.");
    await expect(needs).toContainText("There's no Claude credential.");
    await dialog.getByRole("button", { name: "Save anyway" }).click();
    await expect(dialog).toBeHidden();

    const notice = section.getByRole("status", { name: "Restart needed" });
    await expect(notice).toContainText("Restart the factory to use this");
    await expect(notice).toContainText("It's running pretend agents; real agents start after a restart.");
    await expect(notice).toContainText("make service-restart");
    await expectAccessibleInBothThemes(page);
    await expect(notice.getByRole("button", { name: "Restart now" })).toHaveCount(0);
    await expect(section.getByText("From Settings", { exact: true })).toBeVisible();

    const restart = await page.request.post(`${factory.url}/api/factory/restart`, { data: {} });
    expect(restart.status()).toBe(409);
    expect((await restart.json()).error).toContain("isn't running as the always-on service");

    // Saved like the other Settings: in the checkpoint, so it outlives the restart.
    await expect.poll(() => readFileSync(join(factory.dataDir, "canned-foreman.json"), "utf8")).toContain('"agentMode":"real"');
  } finally {
    factory.stop();
  }
});

test("under the always-on service, Restart now restarts the factory once the checks pass", async ({ page }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_DOCKER: "ready", FACTORY_FAKE_SERVICE: "1", ANTHROPIC_API_KEY: "sk-ant-api03-e2e-not-a-real-key" });
  try {
    await page.goto(`${factory.url}/settings/factory`);
    const section = agents(page);
    await openForTesting(section);
    await section.getByRole("radio", { name: /Real agents/ }).check();
    await section.getByRole("button", { name: "Save agent settings" }).click();

    const dialog = page.getByRole("dialog", { name: "Switch to real agents?" });
    await expect(dialog.getByRole("list", { name: "What real agents need" })).toContainText("There is a Claude credential.");
    await dialog.getByRole("button", { name: "Switch to real agents" }).click();
    await expect(dialog).toBeHidden();

    const notice = section.getByRole("status", { name: "Restart needed" });
    await notice.getByRole("button", { name: "Restart now" }).click();
    await expect(notice.getByRole("button", { name: "Restarting…" })).toBeDisabled();
  } finally {
    factory.stop();
  }
});

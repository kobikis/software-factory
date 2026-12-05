import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { startOwnFactory } from "./own-factory";

// Settings → Agents (README "Agents"): pretend or real agents and the sandbox image, saved as
// Settings and used from the next start. Docker is always a fake here (FACTORY_FAKE_DOCKER), and
// the always-on service too (FACTORY_FAKE_SERVICE): no test runs docker or restarts anything.

const agents = (page: Page) => page.getByRole("region", { name: "Agents", exact: true });

test("switching to real agents is refused while what they need is missing", async ({ page }) => {
  await page.goto("/settings");
  const section = agents(page);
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
    await page.goto(`${factory.url}/settings`);
    const section = agents(page);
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
    await page.goto(`${factory.url}/settings`);
    const section = agents(page);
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
    await page.goto(`${factory.url}/settings`);
    const section = agents(page);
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

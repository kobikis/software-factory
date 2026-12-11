import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";
import { startOwnFactory } from "./own-factory";

// The Target Repo page's sandbox image (ADR-0018). The factory's own server builds with the fake
// SandboxImages: FACTORY_FAKE_REPO_DOCKERFILES gives kobikis/example-app a short .sandcastle/Dockerfile on
// main, and FACTORY_FAKE_SANDBOX_BUILD=fail-repo-once fails its first build a moment after it starts and
// takes a moment over each later one. Nothing runs docker.

const REPO_TITLE = "kobikis/example-app's Repo image failed to build. Its Runs wait until you retry or use the base image.";
const TAG = /^sandcastle:kobikis-example-app-[0-9a-f]+$/;

function imagePanel(page: Page) {
  return page.getByRole("region", { name: "Sandbox image" });
}

test("the Target Repo page shows its image as it builds, fails, runs on the base image and is rebuilt", async ({ page }) => {
  const api = page.request;
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_REPO_DOCKERFILES: "kobikis/example-app", FACTORY_FAKE_SANDBOX_BUILD: "fail-repo-once" });
  try {
    // An Order on the repo looks at its Dockerfile, and its image starts building.
    await page.goto(factory.url);
    await startOrderFromDialog(page, "Add a dark mode toggle in the repo's own image");

    // The repo's page, before the Brain has one for it, follows the build live: building, then failed.
    await page.goto(`${factory.url}/brain/repos/kobikis/example-app.md`);
    await expect(page.getByRole("heading", { level: 1, name: "kobikis/example-app" })).toBeVisible();
    const panel = imagePanel(page);
    await expect(panel.getByTestId("sandbox-image-state")).toHaveText("Building…");
    await expect(panel.getByRole("button", { name: "Building…" })).toBeDisabled();
    await expect(panel.getByTestId("sandbox-image-state")).toHaveText("Failed", { timeout: 30_000 });
    await expect(panel.getByTestId("sandbox-image-summary")).toHaveText(
      "Its Repo image failed to build. Its Runs wait until you rebuild it, or retry or use the base image from the Inbox.",
    );
    const failedLog = panel.getByRole("link", { name: "Last build log" });
    const failedText = await (await api.get(`${factory.url}${await failedLog.getAttribute("href")}`)).text();
    expect(failedText).toContain("E: Unable to locate package postgresql-15-pgvector");
    await expectAccessibleInBothThemes(page);

    // Use the base image, from the Inbox: the page says the repo runs on the base image by the owner's choice.
    await page.goto(`${factory.url}/inbox`);
    const card = await openInboxItem(page, REPO_TITLE, { kind: "Sandbox image failed", timeout: 30_000 });
    await card.getByRole("button", { name: /^Use the base image/ }).click();
    await card.getByRole("button", { name: "Use the base image", exact: true }).click();
    await expect(inboxRows(page, REPO_TITLE)).toHaveCount(0);

    await page.goto(`${factory.url}/brain/repos/kobikis/example-app.md`);
    await expect(panel.getByTestId("sandbox-image-state")).toHaveText("Base image by your choice");
    await expect(panel.getByTestId("sandbox-image-tag")).toHaveText("base image: override software-factory-sandbox:fake0base0");
    await expect(panel.getByRole("link", { name: "Last build log" })).toBeVisible();

    // Rebuild builds its own image now, and the page follows it until it is built.
    await panel.getByRole("button", { name: "Rebuild" }).click();
    await expect(panel.getByTestId("sandbox-image-state")).toHaveText("Building…");
    await expect(panel.getByTestId("sandbox-image-state")).toHaveText("Built", { timeout: 30_000 });
    await expect(panel.getByTestId("sandbox-image-tag")).toHaveText(TAG);
    await expect(panel.getByTestId("sandbox-image-summary")).toHaveText("Its Runs use its Repo image, built from its .sandcastle/Dockerfile on the base image.");
    const builtAt = panel.getByTestId("sandbox-image-built-at").locator("time");
    expect(Date.now() - Date.parse((await builtAt.getAttribute("datetime"))!)).toBeLessThan(5 * 60_000);
    const builtLog = panel.getByRole("link", { name: "Last build log" });
    const served = await api.get(`${factory.url}${await builtLog.getAttribute("href")}`);
    expect(served.headers()["content-type"]).toBe("text/plain; charset=utf-8");
    expect(served.headers()["content-security-policy"]).toContain("sandbox");
    expect(await served.text()).toMatch(/naming to docker\.io\/library\/sandcastle:kobikis-example-app-[0-9a-f]+ done/);
    await expectAccessibleInBothThemes(page);

    // A repo without a Dockerfile runs on the base image, with nothing of its own to rebuild.
    await page.goto(factory.url);
    await startOrderFromDialog(page, "Add a footer on the base image", "kobikis/plain-app");
    await page.goto(`${factory.url}/brain/repos/kobikis/plain-app.md`);
    await expect(panel.getByTestId("sandbox-image-state")).toHaveText("Base image");
    await expect(panel.getByTestId("sandbox-image-tag")).toHaveText("base image software-factory-sandbox:fake0base0");
    await expect(panel.getByRole("link", { name: "The base image's last build log" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Rebuild" })).toHaveCount(0);
  } finally {
    factory.stop();
  }
});

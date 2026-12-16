import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { startOrderFromDialog } from "./new-order";

// The canned PM proposes the repo a request names as `propose-repo:owner/name`
// in its first grilling round.

async function proposingOrder(page: Page) {
  const suffix = randomUUID().slice(0, 8);
  const web = `kobikis/proposed-web-${suffix}`;
  const api = `kobikis/proposed-api-${suffix}`;
  const request = `Add an Export button ${suffix} propose-repo:${api}`;
  await page.goto("/");
  await startOrderFromDialog(page, request, web);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const conversation = page.getByRole("list", { name: "Conversation" });
  await expect(conversation.getByTestId("proposed-repo")).toContainText(`${api}: the change needs it too.`);
  return { web, api, conversation };
}

test("the owner accepts the PM's proposed Target Repo with their answer, and grilling starts again with it", async ({ page }) => {
  const { api, conversation } = await proposingOrder(page);
  const send = page.getByRole("button", { name: "Send answer" });

  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  // The round can't be answered without a decision on the proposed repo.
  await expect(send).toBeDisabled();
  await page.getByRole("radio", { name: `Add ${api}` }).check();
  await send.click();

  await expect(conversation).toContainText(`Added ${api} as a Target Repo.`);
  // The grilling starts again, with the added repo in view, from round 1 of its new Run.
  await expect(page.getByLabel("Your answer")).toBeVisible();
  await expect(conversation.getByText(/^Grilling round \d+$/)).toHaveCount(2);
});

test("the owner declines the PM's proposed Target Repo, and the grilling goes on without it", async ({ page }) => {
  const { api, conversation } = await proposingOrder(page);

  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("radio", { name: "Don't add it" }).check();
  await page.getByRole("button", { name: "Send answer" }).click();

  await expect(conversation).toContainText(`Didn't add ${api} as a Target Repo.`);
  await expect(conversation.getByText("Grilling round 2")).toBeVisible();
});

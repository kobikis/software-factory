import { expect, type Page } from "@playwright/test";
import { openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";

// The server's agents are canned: the PM grills for two rounds and ends with
// three Holdout Scenarios, writes the canned spec and cuts four canned Tickets
// (the Implementer of "Saved settings" asks a Question first), and the canned
// Verifier passes every scenario. The repo host is in memory and its repos
// have no CI, so the merge Gate opens as soon as the PR is pushed.

/** Takes a new Order on its own repo through grilling, the spec Gate and Building to its merge Gate; `factory`: the URL of a factory of the test's own. */
export async function orderAtMergeGate(page: Page, inbox: Page, request: string, targetRepo: string, factory = "") {
  await page.goto(`${factory}/`);
  await startOrderFromDialog(page, request, targetRepo);
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");

  await inbox.goto(`${factory}/inbox`);
  await (await openInboxItem(inbox, request, { kind: "Spec Gate" })).getByRole("button", { name: "Approve" }).click();
  const question = await openInboxItem(inbox, request, { kind: "Question", timeout: 15_000 });
  await question.getByLabel("Your answer").fill("Local storage.");
  await question.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Merge Gate", { timeout: 20_000 });
}

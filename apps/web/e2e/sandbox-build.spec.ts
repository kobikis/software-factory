import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";
import { startOwnFactory } from "./own-factory";

// A failed sandbox base image build (ADR-0018). The factory's own server here builds with the fake
// SandboxImages: FACTORY_FAKE_SANDBOX_BUILD=fail-once has its base image missing at start and its first
// build fail with a canned log; Retry builds it. Nothing runs docker. Slack is the fake (FACTORY_FAKE_SLACK=1).

const TITLE = "The sandbox base image failed to build. Every Run waits until you retry.";

interface PostedMessage {
  ts: string;
  text: string;
  blocks?: { type: string; elements?: { action_id: string; text: { text: string } }[] }[];
}

async function slackMessages(api: APIRequestContext, url: string): Promise<PostedMessage[]> {
  return ((await (await api.get(`${url}/api/fake-slack`)).json()) as { messages: PostedMessage[] }).messages;
}

test("a failed base image build waits in the Inbox with its log and Retry only; Runs wait, and Retry builds it and starts them", async ({ page, request: api }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_SANDBOX_BUILD: "fail-once", FACTORY_FAKE_SLACK: "1" });
  try {
    await page.goto(`${factory.url}/inbox`);
    // The fake build fails a moment after start, as a real one would after minutes.
    const card = await openInboxItem(page, TITLE, { kind: "Sandbox image failed", timeout: 30_000 });
    await expect(card.getByTestId("sandbox-build-failed")).toHaveText(
      /^The factory couldn't build its sandbox base image software-factory-sandbox:fake0base0: docker build exited with code 1\. Every Run waits until it's built, and none counts as a failed attempt\.$/,
    );
    const log = card.getByRole("region", { name: "End of the build log" });
    await expect(log).toContainText("#5 12.31 E: Unable to locate package gh");
    await expect(log).toContainText("exit code: 100");
    await expect(card).toContainText("Retry builds the base image again, once you have fixed what stopped it");
    await expect(card.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(card.getByRole("button", { name: /Dismiss/ })).toHaveCount(0);
    await expectAccessibleInBothThemes(page);

    // R has no reject to open.
    await page.keyboard.press("r");
    await expect(card.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    // Slack has it too, with Retry only.
    let posted: PostedMessage | undefined;
    await expect
      .poll(async () => {
        posted = (await slackMessages(api, factory.url)).find((message) => message.text.includes(TITLE));
        return posted;
      })
      .toBeDefined();
    expect(JSON.stringify(posted!.blocks)).toContain("E: Unable to locate package gh");
    expect(posted!.blocks!.find((block) => block.type === "actions")!.elements!.map((element) => element.text.text)).toEqual(["Retry"]);

    // A new Order's first Run waits for the image, and counts as no attempt.
    await page.goto(factory.url);
    const request = "Add a dark mode toggle while the image is broken";
    await startOrderFromDialog(page, request);
    const orderUrl = page.url();
    const conversation = page.getByRole("list", { name: "Conversation" });
    await expect(conversation).toContainText("The sandbox base image failed to build, so the Order's next Run waits until you retry it from the Inbox.");

    // Retry builds it: the item goes, Slack's message is updated in place, and the Run starts.
    await page.goto(`${factory.url}/inbox`);
    const again = await openInboxItem(page, TITLE, { kind: "Sandbox image failed" });
    await again.getByRole("button", { name: "Retry" }).click();
    await expect(inboxRows(page, TITLE)).toHaveCount(0);
    await expect.poll(async () => (await slackMessages(api, factory.url)).find((message) => message.ts === posted!.ts)?.text).toContain("*Retried* via UI");

    await page.goto(orderUrl);
    await expect(conversation).toContainText("Before I write the spec, a few questions.");
    await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  } finally {
    factory.stop();
  }
});

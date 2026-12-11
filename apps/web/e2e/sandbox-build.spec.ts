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

// A Target Repo's own image (ADR-0018): FACTORY_FAKE_REPO_DOCKERFILES gives kobikis/example-app a short
// .sandcastle/Dockerfile on main, and FACTORY_FAKE_SANDBOX_BUILD=fail-repo-twice fails its first two builds.
const REPO_TITLE = "kobikis/example-app's sandbox image failed to build. Its Runs wait until you retry or use the base image.";

test("a repo's failed image build waits in the Inbox with its log, Retry and Use the base image; Use the base image starts its Runs", async ({ page, request: api }) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_REPO_DOCKERFILES: "kobikis/example-app", FACTORY_FAKE_SANDBOX_BUILD: "fail-repo-twice", FACTORY_FAKE_SLACK: "1" });
  try {
    // The Order's first Run waits while the repo's image builds.
    await page.goto(factory.url);
    await startOrderFromDialog(page, "Add a dark mode toggle in the repo's own image");
    const orderUrl = page.url();
    const conversation = page.getByRole("list", { name: "Conversation" });
    await expect(conversation).toContainText(
      "The factory is building kobikis/example-app's sandbox image from its .sandcastle/Dockerfile, so the Order's next Run waits until it's built.",
    );

    await page.goto(`${factory.url}/inbox`);
    const card = await openInboxItem(page, REPO_TITLE, { kind: "Sandbox image failed", timeout: 30_000 });
    await expect(card.getByTestId("sandbox-build-failed")).toHaveText(
      /^The factory couldn't build kobikis\/example-app's sandbox image sandcastle:kobikis-example-app-[0-9a-f]+ from \.sandcastle\/Dockerfile on its default branch: docker build exited with code 1\. Its Runs wait until it's built, and none counts as a failed attempt\.$/,
    );
    await expect(card.getByRole("region", { name: "End of the build log" })).toContainText("E: Unable to locate package postgresql-15-pgvector");
    await expect(card).toContainText("Use the base image runs the repo's Runs on the base image until that file changes.");
    await expect(card.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(card.getByRole("button", { name: /^Use the base image/ })).toBeVisible();
    await expectAccessibleInBothThemes(page);

    // Slack has it too, with both buttons.
    let posted: PostedMessage | undefined;
    await expect
      .poll(async () => {
        posted = (await slackMessages(api, factory.url)).find((message) => message.text.includes(REPO_TITLE));
        return posted;
      })
      .toBeDefined();
    expect(posted!.blocks!.find((block) => block.type === "actions")!.elements!.map((element) => element.text.text)).toEqual(["Retry", "Use the base image"]);

    // Retry builds it again; this build fails too, and the item is back.
    await card.getByRole("button", { name: "Retry" }).click();
    await expect(inboxRows(page, REPO_TITLE)).toHaveCount(0);
    const again = await openInboxItem(page, REPO_TITLE, { kind: "Sandbox image failed", timeout: 30_000 });

    // Use the base image asks first, then the repo's Runs start on the base image.
    await again.getByRole("button", { name: /^Use the base image/ }).click();
    await expect(again).toContainText("Use the base image: kobikis/example-app?");
    await expectAccessibleInBothThemes(page);
    await again.getByRole("button", { name: "Use the base image", exact: true }).click();
    await expect(inboxRows(page, REPO_TITLE)).toHaveCount(0);

    await page.goto(orderUrl);
    await expect(conversation).toContainText("Before I write the spec, a few questions.");
    await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  } finally {
    factory.stop();
  }
});

// A .sandcastle/Dockerfile still in the old full-template form (ADR-0018): FACTORY_FAKE_OLD_FORM_DOCKERFILES gives
// kobikis/example-app one on main. The factory refuses it before any build.
const OLD_FORM_TITLE = "kobikis/example-app's .sandcastle/Dockerfile needs converting to the short form. Its Runs wait until you convert it or use the base image.";

test("an old-form Dockerfile is refused into the Inbox with the short form, a docs link, Check again and Use the base image; Use the base image starts its Runs", async ({
  page,
  request: api,
}) => {
  test.slow();
  const factory = await startOwnFactory({ FACTORY_FAKE_OLD_FORM_DOCKERFILES: "kobikis/example-app", FACTORY_FAKE_SLACK: "1" });
  try {
    // The Order's first Run waits, and nothing is built.
    await page.goto(factory.url);
    await startOrderFromDialog(page, "Add a dark mode toggle on an old Dockerfile");
    const orderUrl = page.url();
    const conversation = page.getByRole("list", { name: "Conversation" });
    await expect(conversation).toContainText(
      "kobikis/example-app's .sandcastle/Dockerfile isn't in the short form, so the Order's next Run waits until you convert it or use the base image from the Inbox.",
    );

    await page.goto(`${factory.url}/inbox`);
    const card = await openInboxItem(page, OLD_FORM_TITLE, { kind: "Sandbox Dockerfile needs converting" });
    await expect(card.getByTestId("sandbox-dockerfile-old-form")).toContainText(
      "The factory won't build .sandcastle/Dockerfile on kobikis/example-app's default branch: it isn't in the short form (its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE).",
    );
    const shortForm = card.getByRole("region", { name: "The short form" });
    await expect(shortForm).toContainText("ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}");
    await expect(shortForm).toContainText("USER root");
    await expect(card.getByRole("link", { name: /How to write \.sandcastle\/Dockerfile/ })).toHaveAttribute(
      "href",
      "https://github.com/kobikis/software-factory/blob/main/docs/reference.md#sandbox-images",
    );
    await expect(card).toContainText("Use the base image runs the repo's Runs on the base image until that file changes.");
    await expect(card.getByRole("button", { name: "Check again" })).toBeVisible();
    await expect(card.getByRole("button", { name: /^Use the base image/ })).toBeVisible();
    await expectAccessibleInBothThemes(page);

    // Slack has it too, with both buttons.
    let posted: PostedMessage | undefined;
    await expect
      .poll(async () => {
        posted = (await slackMessages(api, factory.url)).find((message) => message.text.includes(OLD_FORM_TITLE));
        return posted;
      })
      .toBeDefined();
    expect(JSON.stringify(posted!.blocks)).toContain("ARG FACTORY_BASE_IMAGE");
    expect(posted!.blocks!.find((block) => block.type === "actions")!.elements!.map((element) => element.text.text)).toEqual(["Check again", "Use the base image"]);

    // Check again reads the file again: still the old form, so the item is back.
    await card.getByRole("button", { name: "Check again" }).click();
    const again = await openInboxItem(page, OLD_FORM_TITLE, { kind: "Sandbox Dockerfile needs converting" });

    // Use the base image asks first, then the repo's Runs start on the base image.
    await again.getByRole("button", { name: /^Use the base image/ }).click();
    await expect(again).toContainText("Use the base image: kobikis/example-app?");
    await again.getByRole("button", { name: "Use the base image", exact: true }).click();
    await expect(inboxRows(page, OLD_FORM_TITLE)).toHaveCount(0);

    await page.goto(orderUrl);
    await expect(conversation).toContainText("Before I write the spec, a few questions.");
    await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  } finally {
    factory.stop();
  }
});

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { inboxRows, openInboxItem, selectedItem } from "./inbox";
import { startOrderFromDialog } from "./new-order";
import { READINESS_LINE } from "./readiness-lines";

// The server's PM is a canned fake (two grilling rounds, then the canned spec)
// and its Slack Surface runs on a fake Slack (FACTORY_FAKE_SLACK=1) reachable
// at /api/fake-slack. The tracker is in memory.

const FACTORY_CHANNEL = "CFACTORY";

interface PostedMessage {
  channel: string;
  threadTs?: string;
  ts: string;
  text: string;
  blocks?: { type: string; elements?: { action_id: string; value: string }[] }[];
}

interface OpenedModal {
  triggerId: string;
  view: { callback_id: string; private_metadata: string };
}

async function fakeSlack(
  api: APIRequestContext,
): Promise<{ botUserId: string; messages: PostedMessage[]; modals: OpenedModal[] }> {
  const response = await api.get("/api/fake-slack");
  expect(response.ok()).toBe(true);
  return response.json();
}

/** Delivers a raw Slack payload, as Socket Mode would. */
async function slackDelivers(api: APIRequestContext, body: Record<string, unknown>) {
  const response = await api.post("/api/fake-slack", { data: body });
  expect(response.ok()).toBe(true);
}

async function startOrderInUi(page: Page, request: string) {
  await page.goto("/");
  await startOrderFromDialog(page, request);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
}

function conversation(page: Page) {
  return page.getByRole("list", { name: "Conversation" }).getByRole("listitem").filter({ has: page.getByTestId("author"), hasNotText: READINESS_LINE });
}

/** Answers both canned grilling rounds in the UI, so the canned PM writes its spec. */
async function grillToSpecGate(page: Page) {
  await expect(conversation(page).first()).toContainText("Grilling round 1");
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(conversation(page).nth(2)).toContainText("Grilling round 2");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("Spec Gate");
}

/** The spec Gate's message in the Order's Slack thread, found by the Order's request. */
async function gateMessage(api: APIRequestContext, request: string): Promise<PostedMessage> {
  let found: PostedMessage | undefined;
  await expect
    .poll(async () => {
      const { messages } = await fakeSlack(api);
      const root = messages.find(
        (message) => message.channel === FACTORY_CHANNEL && message.threadTs === undefined && message.text.includes(request),
      );
      found = messages.find((message) => message.threadTs === root?.ts && message.text.startsWith("*Inbox:*"));
      return found;
    })
    .toBeDefined();
  return found!;
}

async function currentGateMessage(api: APIRequestContext, ts: string): Promise<PostedMessage | undefined> {
  return (await fakeSlack(api)).messages.find((message) => message.ts === ts);
}

function buttons(message: PostedMessage | undefined) {
  return message?.blocks?.find((block) => block.type === "actions")?.elements ?? [];
}


test("the spec Gate approved in the UI Inbox is resolved in the Slack thread too", async ({ page, request: api }) => {
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await startOrderInUi(page, request);
  await grillToSpecGate(page);

  // The Order detail shows the published spec and points to the Inbox.
  await expect(page.getByRole("region", { name: "Spec" })).toContainText(/Canned spec.*Spec #\d+ on the tracker/);
  await expect(page.getByTestId("small-order")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Waiting on" })).toContainText("Approve the spec: Canned spec");
  await expect(page.getByRole("region", { name: "Waiting on" }).getByRole("link", { name: "Open in the Inbox" })).toBeVisible();

  // Slack: the Gate is in the Order's thread with Approve and Reject.
  const gate = await gateMessage(api, request);
  expect(buttons(gate).map((button) => button.action_id)).toEqual(["inbox_approve", "inbox_reject"]);

  // UI: the Gate is in the Inbox; approve it there.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Inbox" }).click();
  await expect(inboxRows(page, request)).toContainText("Approve the spec: Canned spec");
  const item = await openInboxItem(page, request);
  await expect(item).toContainText("Acceptance criteria");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, request)).toHaveCount(0);

  // Both Surfaces show it resolved, and the Order moved on past the Gate (Ticketing, then building its Tickets).
  await expect.poll(async () => (await currentGateMessage(api, gate.ts))?.text).toContain("*Approved* via UI.");
  expect(buttons(await currentGateMessage(api, gate.ts))).toEqual([]);
  await page.goto("/");
  await expect(page.getByRole("listitem").filter({ hasText: request })).toContainText(/Ticketing|Building|Verifying/);
});

test("rejecting the spec Gate in Slack with a comment resolves it in the UI and resumes grilling", async ({
  page,
  request: api,
}) => {
  const request = `Fix the login redirect ${randomUUID()}`;
  await startOrderInUi(page, request);
  await grillToSpecGate(page);
  const orderUrl = page.url();
  const gate = await gateMessage(api, request);
  const itemId = buttons(gate).find((button) => button.action_id === "inbox_reject")!.value;
  await page.goto("/inbox");
  await openInboxItem(page, request);

  // Slack: click Reject, which asks for a comment in a modal, then submit it.
  const triggerId = `trigger-${randomUUID()}`;
  await slackDelivers(api, {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: triggerId,
    container: { type: "message", message_ts: gate.ts, channel_id: gate.channel, is_ephemeral: false },
    channel: { id: gate.channel },
    message: { type: "message", ts: gate.ts, thread_ts: gate.threadTs, text: gate.text },
    actions: [{ type: "button", action_id: "inbox_reject", block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  });
  let modal: OpenedModal | undefined;
  await expect
    .poll(async () => {
      modal = (await fakeSlack(api)).modals.find((candidate) => candidate.triggerId === triggerId);
      return modal;
    })
    .toBeDefined();
  await slackDelivers(api, {
    type: "view_submission",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    view: {
      id: "V1",
      type: "modal",
      callback_id: modal!.view.callback_id,
      private_metadata: modal!.view.private_metadata,
      state: { values: { comment: { comment: { type: "plain_text_input", value: "Keep the old URL working." } } } },
    },
  });

  // UI: the item leaves the Inbox, a toast says Slack rejected it, and the selection moves on. The Order is back in
  // Grilling with the comment.
  await expect(inboxRows(page, request)).toHaveCount(0);
  await expect(page.getByText("Resolved in Slack: Rejected")).toBeVisible();
  await expect(selectedItem(page)).not.toContainText("Keep the old URL working.");
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveText("Grilling");
  await expect(conversation(page).nth(5)).toContainText("Keep the old URL working.");
  await expect(conversation(page).nth(5)).toContainText("via Slack");
  await expect(conversation(page).nth(6)).toContainText("Grilling round 3");

  // Slack: the Gate message shows the rejection, without buttons.
  await expect
    .poll(async () => (await currentGateMessage(api, gate.ts))?.text)
    .toContain("*Rejected* via Slack: Keep the old URL working.");
  expect(buttons(await currentGateMessage(api, gate.ts))).toEqual([]);
});

test("the spec Gate shows the budget estimate and takes a cap, which becomes the Order's cap", async ({ page }) => {
  const request = `Add a settings export ${randomUUID()}`;
  await startOrderInUi(page, request);
  await grillToSpecGate(page);
  const orderUrl = page.url();

  await page.goto("/inbox");
  const item = await openInboxItem(page, request);
  // The estimate and its basis: this repo's cost per landed Ticket, or the default cap without history.
  await expect(item.getByTestId("spec-gate-estimate")).toContainText(/^Estimate: (\$\d+\.\d\d per landed Ticket|none yet)/);
  const cap = item.getByLabel("Cap (optional)");
  await expect(cap).toHaveValue("");

  await cap.fill("nope");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(item.getByRole("alert")).toContainText("The cost cap must be a positive dollar amount");
  await expect(inboxRows(page, request)).toHaveCount(1);

  await cap.fill("$45");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, request)).toHaveCount(0);

  await page.goto(orderUrl);
  await expect(page.getByTestId("order-cap")).toHaveText("$45.00");
});

test("a small Order's spec Gate shows its one Ticket; approving it starts Building, and its page says so once closed", async ({ page, request: api }) => {
  // It goes from the request to the merged Order.
  test.setTimeout(60_000);
  // The canned PM plans an Order whose request says so as a small one (CANNED_SMALL_ORDER).
  const request = `Rename the toggle ${randomUUID()} (the canned PM plans it small)`;
  await page.goto("/");
  await startOrderFromDialog(page, request, `kobikis/small-${randomUUID().slice(0, 8)}`);
  await grillToSpecGate(page);
  const orderUrl = page.url();
  const planned = page.getByTestId("small-order");
  await expect(planned).toHaveText("Planned as a small Order: its first spec and Ticket came from one PM Run.");

  // Slack: the same Ticket, in the Order's thread.
  const gate = await gateMessage(api, request);
  const inSlack = JSON.stringify(gate.blocks);
  for (const words of ["Small Order", "The whole change", "Everything the owner asked for.", "Risk: low"]) expect(inSlack).toContain(words);

  // UI: the Ticket whole, with the spec. Approving with a cap publishes it and starts it, with no Ticketing Run.
  await page.goto("/inbox");
  const item = await openInboxItem(page, request);
  const ticket = item.getByRole("region", { name: "Small Order: its one Ticket" });
  await expect(ticket).toContainText("The whole change");
  await expect(ticket).toContainText("Everything the owner asked for.");
  await expect(ticket.getByRole("definition")).toHaveText(["frontend", "low", "ui"]);
  await expect(item).toContainText("Out of scope");
  await item.getByLabel("Cap (optional)").fill("$45");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(page, request)).toHaveCount(0);

  await page.goto(orderUrl);
  await expect(conversation(page).filter({ hasText: "Published the small Order's one Ticket." })).toHaveCount(1);
  await expect(page.getByTestId("order-cap")).toHaveText("$45.00");
  await expect(planned).toBeVisible();
  await expect(page.getByTestId("order-phase")).toHaveText(/Building|Verifying|Merge Gate/);

  await page.goto("/inbox");
  await (await openInboxItem(page, request, { kind: "Merge Gate", timeout: 20_000 })).getByRole("button", { name: "Merge" }).click();
  await expect(inboxRows(page, request, "Merge Gate")).toHaveCount(0);
  await page.goto(orderUrl);
  await expect(page.getByTestId("order-phase")).toHaveAttribute("data-phase", "Closed", { timeout: 15_000 });
  await expect(planned).toBeVisible();
});

import { createForeman, INBOX_CHOICE_TEXT, type Foreman, type ForemanCommand } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it, vi } from "vitest";
import { createFakeSlack } from "./fakes.ts";

/** A factory whose sandbox base image failed to build at start (ADR-0018). */
async function buildFailed() {
  const ports = createFakePorts({ now: new Date("2026-12-11T10:00:00Z") });
  ports.sandboxImages.built = false;
  ports.sandboxImages.failNext();
  const real = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const foreman: Foreman = { ...real, execute: (command) => (commands.push(command), real.execute(command)) };
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await foreman.ready();
  await vi.waitFor(() => expect(foreman.inbox().some((candidate) => candidate.kind === "SandboxBuildFailed")).toBe(true));
  const item = foreman.inbox().find((candidate) => candidate.kind === "SandboxBuildFailed")!;
  const message = () => slack.messages().find((candidate) => candidate.text.includes("The sandbox base image failed to build"));
  await vi.waitFor(() => expect(message()).toBeDefined());
  return { ports, foreman, commands, slack, item, message };
}

function click(itemId: string, message: { channel: string; ts: string }) {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: message.ts, channel_id: message.channel, is_ephemeral: false },
    channel: { id: message.channel },
    message: { type: "message", ts: message.ts, text: "" },
    actions: [{ type: "button", action_id: "inbox_approve", block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
  };
}

describe("a failed sandbox image build in Slack", () => {
  it("is posted with the end of the build log and a Retry button only", async () => {
    const { item, message } = await buildFailed();

    const blocks = JSON.stringify(message()!.blocks);
    expect(blocks).toContain("docker build exited with code 1.");
    expect(blocks).toContain("```#5 [ 2/14] RUN apt-get update &amp;&amp; apt-get install");
    expect(blocks).toContain("#5 12.31 E: Unable to locate package gh");
    expect(blocks).toContain(INBOX_CHOICE_TEXT.SandboxBuildFailed);
    expect(message()!.blocks!.find((block) => block.type === "actions")).toEqual({
      type: "actions",
      block_id: `inbox:${item.id}`,
      elements: [{ type: "button", action_id: "inbox_approve", value: item.id, text: { type: "plain_text", text: "Retry" }, style: "primary" }],
    });
  });

  it("retries when the owner clicks Retry, and is updated in place", async () => {
    const { ports, slack, commands, item, message } = await buildFailed();

    await slack.receive(click(item.id, message()!));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "slack" });
    expect(ports.sandboxImages.builds).toBe(2);
    await vi.waitFor(() => expect(message()?.text).toContain("*Retried* via Slack"));
    expect(message()?.blocks?.some((block) => block.type === "actions")).toBe(false);
  });
});

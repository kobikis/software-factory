import { createForeman, INBOX_CHOICE_TEXT, SANDBOX_IMAGES_DOCS_URL, type Foreman, type ForemanCommand } from "@software-factory/foreman";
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

/** A factory whose kobikis/turncall image failed to build on the repo's first Run (ADR-0018). */
async function repoBuildFailed() {
  const ports = createFakePorts({ now: new Date("2026-12-11T10:00:00Z") });
  ports.repoHost.writeFile(TURNCALL, ".sandcastle/Dockerfile", "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\nRUN apt-get install -y redis-server\n");
  ports.sandboxImages.failNextRepo();
  const real = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const foreman: Foreman = { ...real, execute: (command) => (commands.push(command), real.execute(command)) };
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await foreman.ready();
  await real.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TURNCALL });
  await vi.waitFor(() => expect(foreman.inbox().some((candidate) => candidate.kind === "SandboxBuildFailed")).toBe(true));
  const item = foreman.inbox().find((candidate) => candidate.kind === "SandboxBuildFailed")!;
  const message = () => slack.messages().find((candidate) => candidate.text.includes("kobikis/turncall's sandbox image failed to build"));
  await vi.waitFor(() => expect(message()).toBeDefined());
  return { ports, foreman, commands, slack, item, message };
}

const TURNCALL = "kobikis/turncall";

function click(itemId: string, message: { channel: string; ts: string }, actionId = "inbox_approve") {
  return {
    type: "block_actions",
    team: { id: "T1" },
    user: { id: "UOWNER" },
    api_app_id: "A1",
    trigger_id: "trigger-1",
    container: { type: "message", message_ts: message.ts, channel_id: message.channel, is_ephemeral: false },
    channel: { id: message.channel },
    message: { type: "message", ts: message.ts, text: "" },
    actions: [{ type: "button", action_id: actionId, block_id: `inbox:${itemId}`, value: itemId, action_ts: "1" }],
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

describe("a repo's failed sandbox image build in Slack", () => {
  it("is posted with the end of its log, Retry and Use the base image", async () => {
    const { item, message } = await repoBuildFailed();

    const blocks = JSON.stringify(message()!.blocks);
    expect(blocks).toContain("couldn't build kobikis/turncall's sandbox image");
    expect(blocks).toContain("E: Unable to locate package postgresql-15-pgvector");
    expect(blocks).toContain("Use the base image runs the repo's Runs on the base image until that file changes.");
    expect(message()!.blocks!.find((block) => block.type === "actions")).toEqual({
      type: "actions",
      block_id: `inbox:${item.id}`,
      elements: [
        { type: "button", action_id: "inbox_approve", value: item.id, text: { type: "plain_text", text: "Retry" }, style: "primary" },
        { type: "button", action_id: "inbox_reject", value: item.id, text: { type: "plain_text", text: "Use the base image" } },
      ],
    });
  });

  it("runs the repo on the base image when the owner clicks Use the base image, and is updated in place", async () => {
    const { ports, slack, commands, item, message } = await repoBuildFailed();

    await slack.receive(click(item.id, message()!, "inbox_reject"));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "slack" });
    await vi.waitFor(() => expect(message()?.text).toContain("*Using the base image* via Slack"));
    expect(message()?.blocks?.some((block) => block.type === "actions")).toBe(false);
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual(["software-factory-sandbox:fake0base0"]));
  });
});

/** A factory refusing kobikis/turncall's old full-template .sandcastle/Dockerfile on the repo's first Run (ADR-0018). */
async function oldForm() {
  const ports = createFakePorts({ now: new Date("2026-12-11T10:00:00Z") });
  ports.repoHost.writeFile(TURNCALL, ".sandcastle/Dockerfile", "# syntax=docker/dockerfile:1\nFROM node:22-bookworm\nRUN apt-get install -y redis-server\n");
  const real = createForeman(ports);
  const commands: ForemanCommand[] = [];
  const foreman: Foreman = { ...real, execute: (command) => (commands.push(command), real.execute(command)) };
  const slack = createFakeSlack({ foreman, factoryChannel: "CFACTORY", ownerUserId: "UOWNER" });
  await foreman.ready();
  await real.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: TURNCALL });
  const item = foreman.inbox().find((candidate) => candidate.kind === "SandboxDockerfileOldForm")!;
  const message = () => slack.messages().find((candidate) => candidate.text.includes("needs converting to the short form"));
  await vi.waitFor(() => expect(message()).toBeDefined());
  return { ports, foreman, commands, slack, item, message };
}

describe("a repo's old-form sandbox Dockerfile in Slack", () => {
  it("is posted with the short form's example, a link to the docs, Check again and Use the base image", async () => {
    const { item, message } = await oldForm();

    const blocks = JSON.stringify(message()!.blocks);
    expect(blocks).toContain("on kobikis/turncall's default branch: it isn't in the short form (its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE).");
    expect(blocks).toContain("```ARG FACTORY_BASE_IMAGE\\nFROM ${FACTORY_BASE_IMAGE}\\n");
    expect(blocks).toContain(`<${SANDBOX_IMAGES_DOCS_URL}|`);
    expect(blocks).toContain(INBOX_CHOICE_TEXT.SandboxDockerfileOldForm);
    expect(message()!.blocks!.find((block) => block.type === "actions")).toEqual({
      type: "actions",
      block_id: `inbox:${item.id}`,
      elements: [
        { type: "button", action_id: "inbox_approve", value: item.id, text: { type: "plain_text", text: "Check again" }, style: "primary" },
        { type: "button", action_id: "inbox_reject", value: item.id, text: { type: "plain_text", text: "Use the base image" } },
      ],
    });
  });

  it("runs the repo on the base image when the owner clicks Use the base image, and is updated in place", async () => {
    const { ports, slack, commands, item, message } = await oldForm();

    await slack.receive(click(item.id, message()!, "inbox_reject"));

    expect(commands.at(-1)).toEqual({ type: "ResolveInboxItem", itemId: item.id, decision: "reject", from: "slack" });
    await vi.waitFor(() => expect(message()?.text).toContain("*Using the base image* via Slack"));
    expect(message()?.blocks?.some((block) => block.type === "actions")).toBe(false);
    await vi.waitFor(() => expect(ports.agentRunner.runs.map((run) => run.request.image)).toEqual(["software-factory-sandbox:fake0base0"]));
  });
});

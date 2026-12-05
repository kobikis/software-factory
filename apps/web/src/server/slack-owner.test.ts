import { createForeman } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { describe, expect, it } from "vitest";
import { createSlackOwner } from "./slack-owner";

type Env = Readonly<Record<string, string | undefined>>;

async function setup(env: Env = {}, secrets = new InMemoryConnectionSecrets(), { slackFromEnv = false } = {}) {
  const foreman = createForeman(createFakePorts({ now: new Date("2026-12-04T10:00:00Z") }));
  await foreman.ready();
  await foreman.setConnectionState({ name: "slack", state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory" } }, "start");
  let connectionEnv: Env = { ...env, SLACK_BOT_TOKEN: "xoxb-kept" };
  const owner = createSlackOwner({
    foreman,
    secrets,
    env: () => env,
    slackFromEnv: () => slackFromEnv,
    connectionEnv: () => connectionEnv,
    setConnectionEnv: (next) => {
      connectionEnv = next;
    },
  });
  const slackCard = () => foreman.connections().find((connection) => connection.name === "slack");
  return { foreman, secrets, owner, slackCard, connectionEnv: () => connectionEnv };
}

describe("Slack's owner, from the Slack card", () => {
  it("is stored, reaches the Slack Surface at once, and shows on the card beside Slack's other details", async () => {
    const { owner, secrets, slackCard, connectionEnv } = await setup();

    expect(await owner.set(" U0OWNER ")).toEqual({ ok: true });

    expect(await secrets.read("slack-owner-user-id")).toBe("U0OWNER");
    expect(connectionEnv()).toEqual({ SLACK_BOT_TOKEN: "xoxb-kept", SLACK_OWNER_USER_ID: "U0OWNER" });
    expect(slackCard()).toMatchObject({ state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory", owner: "U0OWNER" } });
    expect(owner.details()).toEqual({ owner: "U0OWNER" });
  });

  it("refuses anything that isn't a Slack member id, and changes nothing", async () => {
    const { owner, secrets, slackCard, connectionEnv } = await setup();

    for (const bad of ["", "someone", "<@U0OWNER>", "C0CHANNEL", "u0owner"]) {
      expect(await owner.set(bad)).toEqual({
        ok: false,
        status: 400,
        error: "That isn't a Slack member ID. In Slack, open your profile, choose ⋯ More, then Copy member ID: it looks like U0123ABCD.",
      });
    }
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
    expect(connectionEnv().SLACK_OWNER_USER_ID).toBeUndefined();
    expect(slackCard()?.details).not.toHaveProperty("owner");
  });

  it("is cleared, after which Slack takes requests from no one", async () => {
    const { owner, secrets, slackCard, connectionEnv } = await setup();
    await owner.set("U0OWNER");

    expect(await owner.clear()).toEqual({ ok: true });

    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
    expect(connectionEnv().SLACK_OWNER_USER_ID).toBeUndefined();
    expect(slackCard()).toMatchObject({ state: "connected", details: { workspace: "Acme" } });
    expect(slackCard()?.details).not.toHaveProperty("owner");
    expect(owner.details()).toEqual({});
  });

  it("can't be changed while the env file sets SLACK_OWNER_USER_ID", async () => {
    const { owner, secrets } = await setup({ SLACK_OWNER_USER_ID: "U0ENV" });
    const refusal = {
      ok: false,
      status: 409,
      error: "The env file sets Slack's owner (SLACK_OWNER_USER_ID), which wins over this page. Change it there and restart the factory, or remove it to set the owner here.",
    };

    expect(await owner.set("U0OWNER")).toEqual(refusal);
    expect(await owner.clear()).toEqual(refusal);
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
  });

  it("can't be set here while the env file sets Slack itself: the owner goes there too", async () => {
    const { owner, secrets } = await setup({}, new InMemoryConnectionSecrets(), { slackFromEnv: true });

    expect(await owner.set("U0OWNER")).toEqual({
      ok: false,
      status: 409,
      error: "The env file sets Slack, which wins over this page. Set its owner there too, as SLACK_OWNER_USER_ID, and restart the factory.",
    });
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
  });

  it("says when the env file sets it", async () => {
    const { owner } = await setup({ SLACK_OWNER_USER_ID: "U0ENV" });

    expect(owner.details()).toEqual({ owner: "U0ENV", ownerFromEnv: true });
  });

  it("says why it couldn't be saved, without repeating it", async () => {
    const secrets = new InMemoryConnectionSecrets();
    secrets.write = async () => {
      throw new Error("Couldn't write slack-owner-user-id to the Keychain (security exit 51).");
    };
    const { owner, connectionEnv } = await setup({}, secrets);

    expect(await owner.set("U0OWNER")).toEqual({
      ok: false,
      status: 500,
      error: "Couldn't save Slack's owner: Couldn't write slack-owner-user-id to the Keychain (security exit 51).",
    });
    expect(connectionEnv().SLACK_OWNER_USER_ID).toBeUndefined();
  });
});

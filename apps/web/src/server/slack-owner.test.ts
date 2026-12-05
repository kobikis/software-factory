import { createForeman, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ONE_TIME_CODE_MINUTES as CLAIM_MINUTES, ONE_TIME_CODE_WRONG_TRIES as MAX_WRONG_CLAIMS } from "./one-time-code";
import { CLAIM_REFUSALS, createSlackOwner } from "./slack-owner";

type Env = Readonly<Record<string, string | undefined>>;

const NAMES: Readonly<Record<string, string>> = { U0OWNER: "Olive Owner", U0NEW: "Nadia New" };

async function setup(env: Env = {}, secrets = new InMemoryConnectionSecrets(), { codes = ["482913", "105377", "990001"] } = {}) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  await foreman.ready();
  await foreman.setConnectionState({ name: "slack", state: "connected", details: { workspace: "Acme", bot: "factory", channel: "#factory" } }, "start");
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  let connectionEnv: Env = { ...env, SLACK_BOT_TOKEN: "xoxb-kept" };
  let clock = Date.parse("2026-12-04T10:00:00Z");
  const queue = [...codes];
  const owner = createSlackOwner({
    foreman,
    secrets,
    env: () => env,
    connectionEnv: () => connectionEnv,
    setConnectionEnv: (next) => {
      connectionEnv = next;
    },
    userName: async (userId) => NAMES[userId],
    now: () => clock,
    newCode: () => queue.shift() ?? "000000",
  });
  const slackCard = () => foreman.connections().find((connection) => connection.name === "slack");
  const reasons = () => events.flatMap((event) => (event.type === "ConnectionChanged" ? [event.reason] : []));
  const advance = (ms: number) => {
    clock += ms;
  };
  return { foreman, ports, events, secrets, owner, slackCard, reasons, advance, connectionEnv: () => connectionEnv };
}

/** Starts a claim and gives its code. */
async function started(owner: Awaited<ReturnType<typeof setup>>["owner"], replace = false): Promise<string> {
  const start = await owner.startClaim({ replace });
  if (!start.ok) throw new Error(start.error);
  return start.code;
}

describe("Slack's owner, from the Slack card", () => {
  it("is stored, reaches the Slack Surface at once, and shows on the card with their Slack name beside Slack's other details", async () => {
    const { owner, secrets, slackCard, connectionEnv, reasons } = await setup();

    expect(await owner.set(" U0OWNER ")).toEqual({ ok: true });

    expect(await secrets.read("slack-owner-user-id")).toBe("U0OWNER");
    expect(connectionEnv()).toEqual({ SLACK_BOT_TOKEN: "xoxb-kept", SLACK_OWNER_USER_ID: "U0OWNER" });
    expect(slackCard()).toMatchObject({
      state: "connected",
      details: { workspace: "Acme", bot: "factory", channel: "#factory", owner: "U0OWNER", ownerName: "Olive Owner" },
    });
    expect(owner.details()).toEqual({ owner: "U0OWNER", ownerName: "Olive Owner" });
    expect(reasons()).toEqual(["owner-typed"]);
  });

  it("shows the member ID alone when Slack won't name them", async () => {
    const { owner, slackCard } = await setup();

    await owner.set("U0STRANGER");

    expect(slackCard()?.details).toEqual({ workspace: "Acme", bot: "factory", channel: "#factory", owner: "U0STRANGER" });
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
    const { owner, secrets, slackCard, connectionEnv, reasons } = await setup();
    await owner.set("U0OWNER");

    expect(await owner.clear()).toEqual({ ok: true });

    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
    expect(connectionEnv().SLACK_OWNER_USER_ID).toBeUndefined();
    expect(slackCard()).toMatchObject({ state: "connected", details: { workspace: "Acme" } });
    expect(slackCard()?.details).not.toHaveProperty("owner");
    expect(slackCard()?.details).not.toHaveProperty("ownerName");
    expect(owner.details()).toEqual({});
    expect(reasons()).toEqual(["owner-typed", "owner-cleared"]);
  });

  it("can't be changed or claimed while the env file sets SLACK_OWNER_USER_ID", async () => {
    const { owner, secrets } = await setup({ SLACK_OWNER_USER_ID: "U0ENV" });
    const refusal = {
      ok: false,
      status: 409,
      error: "The env file sets Slack's owner (SLACK_OWNER_USER_ID), which wins over this page. Change it there and restart the factory, or remove it to set the owner here.",
    };

    expect(await owner.set("U0OWNER")).toEqual(refusal);
    expect(await owner.clear()).toEqual(refusal);
    expect(await owner.startClaim({ replace: true })).toEqual(refusal);
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
  });

  it("says when the env file sets it, with the owner's Slack name once looked up", async () => {
    const { owner } = await setup({ SLACK_OWNER_USER_ID: "U0OWNER" });

    expect(owner.details()).toEqual({ owner: "U0OWNER", ownerFromEnv: true });
    expect(await owner.lookUpName()).toBe("Olive Owner");
    expect(owner.details()).toEqual({ owner: "U0OWNER", ownerName: "Olive Owner", ownerFromEnv: true });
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

describe("claiming Slack's owner from Slack", () => {
  it("gives a one-time code of at least 6 digits that lasts 10 minutes", async () => {
    const { owner } = await setup({}, new InMemoryConnectionSecrets(), { codes: [] });
    const real = createSlackOwner({
      foreman: (await setup()).foreman,
      secrets: new InMemoryConnectionSecrets(),
      env: () => ({}),
      connectionEnv: () => ({}),
      setConnectionEnv: () => {},
    });

    const start = await real.startClaim({});
    const second = await real.startClaim({});

    expect(start).toEqual({ ok: true, code: expect.stringMatching(/^\d{6,}$/), expiresAt: expect.any(String) });
    expect(second.ok && start.ok && second.code).not.toBe(start.ok && start.code);
    expect(CLAIM_MINUTES).toBe(10);
    expect(await owner.startClaim({})).toEqual({ ok: true, code: "000000", expiresAt: "2026-12-04T10:10:00.000Z" });
  });

  it("makes whoever DMs the bot the code the owner, stored like a typed owner, and the card shows their Slack name", async () => {
    const { owner, secrets, slackCard, connectionEnv, reasons } = await setup();
    const code = await started(owner);

    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("claimed");

    expect(await secrets.read("slack-owner-user-id")).toBe("U0NEW");
    expect(connectionEnv().SLACK_OWNER_USER_ID).toBe("U0NEW");
    expect(slackCard()?.details).toMatchObject({ owner: "U0NEW", ownerName: "Nadia New" });
    expect(reasons()).toEqual(["owner-claimed"]);
  });

  it("takes the code with spaces around it", async () => {
    const { owner } = await setup();
    const code = await started(owner);

    expect(await owner.claim({ userId: "U0NEW", code: ` ${code} `, direct: true })).toBe("claimed");
  });

  it("refuses a wrong code, and the right one still works after it", async () => {
    const { owner, secrets } = await setup();
    const code = await started(owner);

    expect(await owner.claim({ userId: "U0NEW", code: "111111", direct: true })).toBe("refused");
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("claimed");
  });

  it("refuses an expired code", async () => {
    const { owner, advance, secrets } = await setup();
    const code = await started(owner);

    advance(10 * 60_000 + 1);

    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("refused");
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
  });

  it("takes a code just before it expires", async () => {
    const { owner, advance } = await setup();
    const code = await started(owner);

    advance(10 * 60_000 - 1);

    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("claimed");
  });

  it("refuses a code already used", async () => {
    const { owner, secrets } = await setup();
    const code = await started(owner);
    await owner.claim({ userId: "U0NEW", code, direct: true });

    expect(await owner.claim({ userId: "U0OWNER", code, direct: true })).toBe("refused");
    expect(await secrets.read("slack-owner-user-id")).toBe("U0NEW");
  });

  it("refuses the code anywhere but a DM, and cancels the claim, since others have seen it", async () => {
    const { owner, secrets } = await setup();
    const code = await started(owner);

    expect(await owner.claim({ userId: "U0NEW", code, direct: false })).toBe("refused");
    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("refused");
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
  });

  it("refuses any code when no claim is in progress", async () => {
    const { owner, secrets } = await setup();

    expect(await owner.claim({ userId: "U0NEW", code: "482913", direct: true })).toBe("refused");
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
  });

  it(`cancels the claim after ${MAX_WRONG_CLAIMS} wrong codes, from anyone, so the right one no longer works`, async () => {
    const { owner, secrets } = await setup();
    const code = await started(owner);

    for (const sender of ["U0A", "U0B", "U0A", "U0C", "U0D"]) expect(await owner.claim({ userId: sender, code: "123456", direct: true })).toBe("refused");

    expect(MAX_WRONG_CLAIMS).toBe(5);
    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("refused");
    expect(await secrets.read("slack-owner-user-id")).toBeUndefined();
  });

  it(`still takes the right code after ${MAX_WRONG_CLAIMS - 1} wrong ones`, async () => {
    const { owner } = await setup();
    const code = await started(owner);

    for (let attempt = 1; attempt < MAX_WRONG_CLAIMS; attempt += 1) await owner.claim({ userId: "U0A", code: "123456", direct: true });

    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("claimed");
  });

  it("cancels the old code when a new claim starts", async () => {
    const { owner } = await setup();
    const first = await started(owner);
    const second = await started(owner);

    expect(await owner.claim({ userId: "U0NEW", code: first, direct: true })).toBe("refused");
    expect(await owner.claim({ userId: "U0NEW", code: second, direct: true })).toBe("claimed");
  });

  it("is cancelled from the card, and by typing or clearing the owner there", async () => {
    const { owner } = await setup();

    const cancelled = await started(owner);
    expect(await owner.cancelClaim()).toEqual({ ok: true });
    expect(await owner.claim({ userId: "U0NEW", code: cancelled, direct: true })).toBe("refused");

    const beforeTyping = await started(owner);
    await owner.set("U0OWNER");
    expect(await owner.claim({ userId: "U0NEW", code: beforeTyping, direct: true })).toBe("refused");

    const beforeClearing = await started(owner, true);
    await owner.clear();
    expect(await owner.claim({ userId: "U0NEW", code: beforeClearing, direct: true })).toBe("refused");
  });

  it("asks before replacing an owner: without the confirmation no claim starts", async () => {
    const { owner, secrets } = await setup();
    await owner.set("U0OWNER");

    expect(await owner.startClaim({})).toEqual({
      ok: false,
      status: 409,
      confirm: true,
      error: "Replace the current owner? Olive Owner (U0OWNER) owns this factory. Confirm to start a claim that replaces them.",
    });
    expect(await owner.claim({ userId: "U0NEW", code: "482913", direct: true })).toBe("refused");

    const code = await started(owner, true);
    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("claimed");
    expect(await secrets.read("slack-owner-user-id")).toBe("U0NEW");
  });

  it("says why a claim couldn't be stored, and the owner stays as it was", async () => {
    const secrets = new InMemoryConnectionSecrets();
    secrets.write = async () => {
      throw new Error("Couldn't write slack-owner-user-id to the Keychain (security exit 51).");
    };
    const { owner, connectionEnv } = await setup({}, secrets);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await started(owner);

    expect(await owner.claim({ userId: "U0NEW", code, direct: true })).toBe("refused");

    expect(connectionEnv().SLACK_OWNER_USER_ID).toBeUndefined();
    expect(errors).toHaveBeenCalledWith("Couldn't store Slack's claimed owner: Couldn't write slack-owner-user-id to the Keychain (security exit 51).");
  });
});

describe("the claim's code never leaks", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is in no event, event log record, checkpoint, log line, stored value or answer but the card's own start", async () => {
    const lines: unknown[][] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      });
    }
    const PLANTED = "482913";
    const { owner, foreman, ports, events, secrets, connectionEnv, advance } = await setup({}, new InMemoryConnectionSecrets(), {
      codes: [PLANTED, PLANTED, PLANTED, PLANTED, PLANTED],
    });
    const answers: unknown[] = [];

    // Every way a claim ends: wrong, in a channel, expired, too many wrong, cancelled, replaced, and claimed.
    const cardStart = await owner.startClaim({});
    expect(cardStart).toMatchObject({ code: PLANTED });
    answers.push(await owner.claim({ userId: "U0X", code: "000001", direct: true }));
    answers.push(await owner.claim({ userId: "U0X", code: PLANTED, direct: false }));
    answers.push(await owner.startClaim({}).then(({ code: _shown, ...rest }: Record<string, unknown>) => rest));
    advance(11 * 60_000);
    answers.push(await owner.claim({ userId: "U0X", code: PLANTED, direct: true }));
    await owner.startClaim({});
    for (let attempt = 0; attempt < 5; attempt += 1) answers.push(await owner.claim({ userId: "U0X", code: "000002", direct: true }));
    await owner.startClaim({});
    answers.push(await owner.cancelClaim());
    await owner.startClaim({});
    answers.push(await owner.claim({ userId: "U0NEW", code: PLANTED, direct: true }));
    answers.push(await owner.startClaim({}));
    answers.push(await owner.claim({ userId: "U0X", code: PLANTED, direct: true }));
    await foreman.execute({ type: "StartOrder", request: "Something to checkpoint", targetRepo: "kobikis/example-app" });

    const stored = await Promise.all(
      (["slack-owner-user-id", "slack-bot", "slack-app", "slack-channel"] as const).map((name) => secrets.read(name)),
    );
    const everywhere = JSON.stringify({
      events,
      log: await ports.eventLog.read(),
      checkpoint: ports.stateStore.text,
      lines,
      answers,
      stored,
      connectionEnv: connectionEnv(),
      connections: foreman.connections(),
      inbox: foreman.inbox(),
    });
    expect(events.length).toBeGreaterThan(0);
    expect(everywhere).toContain("U0NEW");
    expect(everywhere).not.toContain(PLANTED);
  });
});

describe("a refused claim says why, on the card and in the factory's log", () => {
  afterEach(() => vi.restoreAllMocks());

  async function refusedWith(prepare: (s: Awaited<ReturnType<typeof setup>>) => Promise<void>, env: Env = {}) {
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    const s = await setup(env);
    await prepare(s);
    const details = s.slackCard()?.details as Record<string, unknown> | undefined;
    return { ...s, warnings, details };
  }

  it("no claim running", async () => {
    const { details, warnings, reasons } = await refusedWith(async ({ owner }) => {
      await owner.claim({ userId: "U0NEW", code: "482913", direct: true });
    });
    expect(details).toMatchObject({ claimRefusal: CLAIM_REFUSALS.noClaim, claimEnded: true, claimRefusedAt: "2026-12-04T10:00:00.000Z" });
    expect(warnings).toEqual([`Slack claim refused: ${CLAIM_REFUSALS.noClaim}`]);
    expect(reasons()).toContain("owner-claim-refused");
  });

  it("an expired code", async () => {
    const { details } = await refusedWith(async ({ owner, advance }) => {
      const code = await started(owner);
      advance(CLAIM_MINUTES * 60_000 + 1);
      await owner.claim({ userId: "U0NEW", code, direct: true });
    });
    expect(details).toMatchObject({ claimRefusal: CLAIM_REFUSALS.expired, claimEnded: true });
  });

  it("a wrong code, with the tries left, and the claim still running", async () => {
    const { details, owner } = await refusedWith(async ({ owner }) => {
      await started(owner);
      await owner.claim({ userId: "U0NEW", code: "111111", direct: true });
      await owner.claim({ userId: "U0NEW", code: "111112", direct: true });
    });
    expect(details).toMatchObject({ claimRefusal: CLAIM_REFUSALS.wrong(MAX_WRONG_CLAIMS - 2) });
    expect(details?.claimEnded).toBeUndefined();
    expect(CLAIM_REFUSALS.wrong(1)).toContain("1 try left");
    expect(await owner.claim({ userId: "U0NEW", code: "482913", direct: true })).toBe("claimed");
  });

  it(`${MAX_WRONG_CLAIMS} wrong codes`, async () => {
    const { details } = await refusedWith(async ({ owner }) => {
      await started(owner);
      for (let attempt = 0; attempt < MAX_WRONG_CLAIMS; attempt += 1) await owner.claim({ userId: "U0A", code: "123456", direct: true });
    });
    expect(details).toMatchObject({ claimRefusal: CLAIM_REFUSALS.voided, claimEnded: true });
  });

  it("the code posted outside a DM", async () => {
    const { details } = await refusedWith(async ({ owner }) => {
      const code = await started(owner);
      await owner.claim({ userId: "U0NEW", code, direct: false });
    });
    expect(details).toMatchObject({ claimRefusal: CLAIM_REFUSALS.notDirect, claimEnded: true });
  });

  it("the env file setting the owner", async () => {
    const { details } = await refusedWith(
      async ({ owner }) => {
        await owner.claim({ userId: "U0NEW", code: "482913", direct: true });
      },
      { SLACK_OWNER_USER_ID: "U0OWNER" },
    );
    expect(details).toMatchObject({ claimRefusal: CLAIM_REFUSALS.setInEnv });
  });

  it("goes away when a new claim starts, and when a claim works", async () => {
    const { owner, slackCard } = await refusedWith(async ({ owner }) => {
      await owner.claim({ userId: "U0NEW", code: "482913", direct: true });
    });
    const code = await started(owner);
    expect((slackCard()?.details as Record<string, unknown>).claimRefusal).toBeUndefined();

    await owner.claim({ userId: "U0NEW", code: "000000", direct: true });
    expect((slackCard()?.details as Record<string, unknown>).claimRefusal).toBeDefined();
    await owner.claim({ userId: "U0NEW", code, direct: true });
    expect(slackCard()?.details).toMatchObject({ owner: "U0NEW" });
    expect((slackCard()?.details as Record<string, unknown>).claimRefusal).toBeUndefined();
  });
});

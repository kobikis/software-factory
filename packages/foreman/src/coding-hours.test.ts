import { describe, expect, it } from "vitest";
import { createForeman, defaultCodingHours, type ForemanEvent, type ForemanOptions } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";
import { isReadinessLine } from "./testing/readiness.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

const ONE_TICKET = [{ key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] }];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Weekdays 09:00–19:00 in UTC. */
const WEEKDAYS_UTC: ForemanOptions = { settings: { codingHours: defaultCodingHours("UTC") } };

/** A Foreman whose clock starts at `now`; 2026-12-04 is a Friday. */
function factory(now: string, options: ForemanOptions = WEEKDAYS_UTC) {
  const ports = createFakePorts({ now: new Date(now) });
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  async function startOrder(request = "Add a dark mode toggle") {
    const started = await foreman.execute({ type: "StartOrder", request, targetRepo: "kobikis/example-app" });
    if (!started.ok) throw new Error(started.error);
    const orderId = started.orderId;
    return { orderId, order: () => foreman.orders().find((candidate) => candidate.id === orderId)! };
  }
  const started = () => events.filter((event) => event.type === "RunStarted").length;
  return { ports, foreman, events, startOrder, started };
}

describe("Coding Hours", () => {
  it("start no new Run while they last, and tell the Order why", async () => {
    const { startOrder, started } = factory("2026-12-04T10:00:00Z");

    const { order } = await startOrder();

    expect(started()).toBe(0);
    expect(order().conversation.findLast(({ text }) => !isReadinessLine(text))?.text).toMatch(/Coding Hours.*19:00/);
  });

  it("let what waited start when they end", async () => {
    const { ports, startOrder, started } = factory("2026-12-04T10:00:00Z");
    const { order } = await startOrder();

    await ports.clock.advance(9 * HOUR - 1);
    expect(started()).toBe(0);
    await ports.clock.advance(1);

    expect(started()).toBe(1);
    expect(order().phase).toBe("Grilling");
  });

  it("let Runs already working finish, but hold the next one", async () => {
    const { ports, startOrder, events, started } = factory("2026-12-04T08:50:00Z");
    await startOrder();
    expect(started()).toBe(1);

    await ports.clock.advance(15 * MINUTE);
    await ports.agentRunner.finish("run-1");

    expect(events).toContainEqual(expect.objectContaining({ type: "RunFinished", runId: "run-1" }));
    expect(started()).toBe(1);
    await ports.clock.advance(10 * HOUR);
    expect(ports.agentRunner.runs.at(-1)?.request.prompt).toContain("to-spec");
  });

  it("keep Ready Tickets waiting, and dispatch them when they end", async () => {
    const { ports, foreman, startOrder } = factory("2026-12-04T05:00:00Z");
    const { order } = await startOrder();
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", SPEC);
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    ports.clock.set(new Date("2026-12-04T09:00:00Z"));
    await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(ONE_TICKET) + "\n```");

    expect(order().tickets[0]?.state).toBe("Ready");

    await ports.clock.advance(10 * HOUR);
    expect(order().tickets[0]?.state).toBe("Running");
  });

  it("don't apply outside their days", async () => {
    // A Saturday.
    const { startOrder, started } = factory("2026-12-05T10:00:00Z");

    await startOrder();

    expect(started()).toBe(1);
  });

  it("follow their time zone", async () => {
    // 07:30 UTC is 09:30 in Jerusalem.
    const { startOrder, started } = factory("2026-12-04T07:30:00Z", {
      settings: { codingHours: defaultCodingHours("Asia/Jerusalem") },
    });

    await startOrder();

    expect(started()).toBe(0);
  });

  it("are off unless set: the Foreman on its own keeps none", async () => {
    const { foreman, startOrder, started } = factory("2026-12-04T10:00:00Z", {});

    await startOrder();

    expect(started()).toBe(1);
    expect(foreman.settings().codingHours.days).toEqual([]);
  });
});

describe("editing Coding Hours in Settings", () => {
  it("changes them, and what waited starts once they no longer cover now", async () => {
    const { foreman, startOrder, started, events } = factory("2026-12-04T10:00:00Z");
    await startOrder();

    const result = await foreman.execute({
      type: "UpdateSettings",
      settings: { codingHours: { days: ["mon", "tue", "wed", "thu"], start: "08:30", end: "18:00" } },
      from: "ui",
    });

    expect(result).toEqual({ ok: true });
    expect(foreman.settings().codingHours).toEqual({ days: ["mon", "tue", "wed", "thu"], start: "08:30", end: "18:00", timeZone: "UTC" });
    expect(events).toContainEqual(expect.objectContaining({ type: "SettingsChanged" }));
    expect(started()).toBe(1);
  });

  it("refuses Coding Hours that end before they start, an unknown day or time zone, and changes nothing", async () => {
    const { foreman } = factory("2026-12-04T10:00:00Z");

    for (const codingHours of [
      { start: "19:00", end: "09:00" },
      { days: ["someday"] },
      { start: "9am" },
      { timeZone: "Mars/Olympus_Mons" },
    ]) {
      const result = await foreman.execute({ type: "UpdateSettings", settings: { codingHours }, from: "ui" } as never);
      expect(result.ok).toBe(false);
    }
    expect(foreman.settings().codingHours).toEqual(defaultCodingHours("UTC"));
  });

  it("re-arms the wait for their new end", async () => {
    const { ports, foreman, startOrder, started } = factory("2026-12-04T10:00:00Z");
    await startOrder();

    await foreman.execute({ type: "UpdateSettings", settings: { codingHours: { end: "12:00" } }, from: "ui" });
    expect(started()).toBe(0);

    await ports.clock.advance(2 * HOUR);
    expect(started()).toBe(1);
  });
});

describe("pausing new Runs from a Surface", () => {
  it("starts no new Run while paused, whatever the Coding Hours, leaves them alone, and says why", async () => {
    // Outside Coding Hours (Friday night), where Runs would otherwise start.
    const { foreman, startOrder, started } = factory("2026-12-04T21:00:00Z");

    expect(await foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: true }, from: "slack" })).toEqual({ ok: true });
    const { order } = await startOrder();

    expect(started()).toBe(0);
    expect(foreman.settings().codingHours).toEqual(defaultCodingHours("UTC"));
    expect(order().conversation.findLast(({ text }) => !isReadinessLine(text))?.text).toBe("New Runs are paused, so the Order's next Run waits until you resume them.");
  });

  it("starts what waited once resumed", async () => {
    const { foreman, startOrder, started } = factory("2026-12-04T21:00:00Z");
    await foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: true }, from: "ui" });
    const { order } = await startOrder();

    await foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: false }, from: "ui" });

    expect(started()).toBe(1);
    expect(order().phase).toBe("Grilling");
  });

  it("is off by default, and refuses anything but on or off", async () => {
    const { foreman } = factory("2026-12-04T21:00:00Z");
    expect(foreman.settings().newRunsPaused).toBe(false);
    expect(await foreman.execute({ type: "UpdateSettings", settings: { newRunsPaused: "yes" } as never, from: "ui" })).toEqual({
      ok: false,
      error: "New Runs are either paused or not.",
    });
  });
});

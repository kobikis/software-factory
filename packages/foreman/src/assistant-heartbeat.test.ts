import { describe, expect, it } from "vitest";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman, type ForemanEvent, type ForemanOptions } from "./index.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TZ = "Asia/Jerusalem";

// Thursday 3 December 2026, 07:00 in Jerusalem (05:00 UTC).
function factory(options: ForemanOptions = { assistantHeartbeat: { everyMinutes: 60, digestAt: "08:00", timeZone: TZ } }) {
  const ports = createFakePorts({ now: new Date("2026-12-03T05:00:00Z") });
  const foreman = createForeman(ports, options);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("the Assistant's heartbeat", () => {
  it("asks the Assistant for the digest at 08:00 on weekdays only, and checks in between", async () => {
    const { ports } = factory();

    await ports.clock.advance(7 * DAY);

    expect(ports.assistant.heartbeats.filter((heartbeat) => heartbeat.digest).map((heartbeat) => heartbeat.at)).toEqual([
      "2026-12-03T06:00:00.000Z", // Thursday
      "2026-12-04T06:00:00.000Z", // Friday
      "2026-12-07T06:00:00.000Z", // Monday
      "2026-12-08T06:00:00.000Z",
      "2026-12-09T06:00:00.000Z",
    ]);
    expect(ports.assistant.heartbeats.length).toBeGreaterThan(7 * 23);
    expect(ports.assistant.heartbeats[0]).toEqual({ heartbeatId: expect.any(String), at: "2026-12-03T06:00:00.000Z", digest: true, timeZone: TZ });
  });

  it("keeps 08:00 in the owner's time zone across a clock change", async () => {
    const ports = createFakePorts({ now: new Date("2026-03-27T12:00:00Z") });
    createForeman(ports, { assistantHeartbeat: { everyMinutes: 24 * 60, digestAt: "08:00", timeZone: "Europe/London" } });

    await ports.clock.advance(4 * DAY);

    // Friday 27 March is GMT; British Summer Time starts on Sunday 29 March.
    expect(ports.assistant.heartbeats.filter((heartbeat) => heartbeat.digest).map((heartbeat) => heartbeat.at)).toEqual([
      "2026-03-30T07:00:00.000Z",
      "2026-03-31T07:00:00.000Z",
    ]);
  });

  it("posts the digest to every Surface", async () => {
    const { ports, foreman, events } = factory();
    await ports.clock.advance(HOUR);

    await ports.assistant.reportHeartbeat({ digest: "Good morning. Nothing on your calendar today." });

    const notice = { id: expect.any(String), kind: "Digest", text: "Good morning. Nothing on your calendar today.", at: "2026-12-03T06:00:00.000Z" };
    expect(events).toEqual([{ type: "AssistantNoticePosted", at: "2026-12-03T06:00:00.000Z", notice }]);
    expect(foreman.assistantNotices()).toEqual([notice]);
  });

  it("stays silent when a heartbeat finds nothing urgent", async () => {
    const { ports, foreman, events } = factory();
    await ports.clock.advance(HOUR);
    await ports.assistant.reportHeartbeat({ digest: "Good morning." });
    events.length = 0;

    for (let hour = 0; hour < 5; hour += 1) {
      await ports.clock.advance(HOUR);
      expect(ports.assistant.heartbeats.at(-1)?.digest).toBe(false);
      await ports.assistant.reportHeartbeat({ urgent: [] });
    }

    expect(events).toEqual([]);
    expect(foreman.assistantNotices()).toHaveLength(1);
  });

  it("speaks up when something is urgent, at any hour", async () => {
    const { ports, events } = factory();
    await ports.clock.advance(HOUR + 14 * HOUR); // 22:00 on Thursday

    await ports.assistant.reportHeartbeat({
      urgent: ["Board call starts at 22:20, in 20 minutes.", "Urgent mail from ops@example.com: production is down"],
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "AssistantNoticePosted",
        notice: expect.objectContaining({
          kind: "Urgent",
          text: "Board call starts at 22:20, in 20 minutes.\nUrgent mail from ops@example.com: production is down",
        }),
      }),
    ]);
  });

  it("says so when the digest couldn't be put together, but not when a check-in fails", async () => {
    const { ports, events } = factory();
    await ports.clock.advance(HOUR);
    await ports.assistant.failHeartbeat("Google refused the Assistant's token refresh (401).");
    await ports.clock.advance(HOUR);
    await ports.assistant.failHeartbeat("Google refused the Assistant's token refresh (401).");

    expect(events).toEqual([
      expect.objectContaining({
        notice: expect.objectContaining({
          kind: "Digest",
          text: "The Assistant couldn't put together today's digest: Google refused the Assistant's token refresh (401).",
        }),
      }),
    ]);
  });

  it("says so when the Assistant can't be reached for the digest", async () => {
    const { ports, events } = factory();
    ports.assistant.heartbeat = () => Promise.reject(new Error("The Assistant has been stopped."));

    await ports.clock.advance(HOUR);

    expect(events).toEqual([
      expect.objectContaining({
        notice: expect.objectContaining({ kind: "Digest", text: "The Assistant couldn't put together today's digest: The Assistant has been stopped." }),
      }),
    ]);
  });

  it("sends no digest while the owner has turned the morning digest off, and still checks in, urgent news included", async () => {
    const { ports, foreman, events } = factory();
    expect(await foreman.execute({ type: "UpdateSettings", settings: { morningDigest: false }, from: "ui" })).toMatchObject({ ok: true });
    events.length = 0;

    await ports.clock.advance(HOUR); // 08:00 on Thursday

    expect(ports.assistant.heartbeats.at(-1)).toMatchObject({ at: "2026-12-03T06:00:00.000Z", digest: false });
    await ports.assistant.reportHeartbeat({ urgent: ["Board call starts at 08:20, in 20 minutes."] });
    expect(events.map((event) => event.type === "AssistantNoticePosted" && event.notice.kind)).toEqual(["Urgent"]);

    await foreman.execute({ type: "UpdateSettings", settings: { morningDigest: true }, from: "ui" });
    await ports.clock.advance(DAY);
    expect(ports.assistant.heartbeats.filter((heartbeat) => heartbeat.digest).map((heartbeat) => heartbeat.at)).toEqual(["2026-12-04T06:00:00.000Z"]);
  });

  it("has no heartbeat unless it is given one", async () => {
    const { ports } = factory({});

    await ports.clock.advance(7 * DAY);

    expect(ports.assistant.heartbeats).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

function startedForeman() {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { foreman, events, ports };
}

describe("starting an Order", () => {
  it("emits an Order-created event with the Order in its first phase", async () => {
    const { foreman, events } = startedForeman();

    const result = await foreman.execute({
      type: "StartOrder",
      request: "Add a dark mode toggle",
      targetRepo: "kobikis/example-app",
    });

    expect(result.ok).toBe(true);
    expect(events).toEqual([
      {
        type: "OrderCreated",
        at: "2026-12-04T10:00:00.000Z",
        order: {
          id: expect.any(String),
          request: "Add a dark mode toggle",
          targetRepo: "kobikis/example-app",
          phase: "Intake",
          createdAt: "2026-12-04T10:00:00.000Z",
        },
      },
    ]);
  });
});

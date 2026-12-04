import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
import { createFakePorts } from "./fakes/index.ts";

const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.";

const SCENARIOS = [
  "A visitor who switches to dark mode on the settings page still sees dark mode after reloading the browser tab.",
  "A visitor whose operating system prefers dark colours sees the dark theme on their very first visit.",
  "Switching themes never moves the page content around or loses text typed into an open form.",
];

/** How the grilling PM ends: its last words, then the Holdout Scenarios in their own block. */
function grillingEnd(scenarios: readonly string[] = SCENARIOS): string {
  return ["That's everything I need to write the spec.", "", "<holdout-scenarios>", JSON.stringify(scenarios), "</holdout-scenarios>"].join("\n");
}

const TWO_TICKETS = [
  { key: "T1", title: "Theme tokens", body: "Add light and dark tokens.", roles: ["frontend"], blockedBy: [] },
  { key: "T2", title: "Header toggle", body: "A toggle in the header.", roles: ["frontend"], blockedBy: ["T1"] },
];

async function grilledOrder(scenarios: readonly string[] = SCENARIOS) {
  const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const started = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "kobikis/example-app" });
  if (!started.ok) throw new Error(started.error);
  const { orderId } = started;
  await ports.agentRunner.finish("run-1", grillingEnd(scenarios));
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  return { ports, foreman, events, orderId, order };
}

describe("Holdout Scenarios", () => {
  it("are written by the grilling PM and kept in the Brain under the Order, out of the conversation and the spec", async () => {
    const { ports, order, orderId } = await grilledOrder();

    const path = `holdout/orders/2026-12-04-add-a-dark-mode-toggle-${orderId.slice(0, 8)}.md`;
    expect(order().holdout).toEqual({ path, scenarioCount: 3, rounds: [] });
    const page = await ports.brainStore.read(path);
    for (const scenario of SCENARIOS) expect(page).toContain(scenario);
    expect(ports.brainStore.commits.at(-1)!.message).toBe('Hold out 3 scenarios for "Add a dark mode toggle"');

    expect(order().conversation.at(-1)).toMatchObject({ author: "PM", text: "That's everything I need to write the spec." });
    const specPrompt = ports.agentRunner.runs[1]!.request.prompt;
    expect(specPrompt).toMatch(/^\/mattpocock-skills:to-spec /);
    for (const scenario of SCENARIOS) expect(specPrompt).not.toContain(scenario);
  });

  it("are asked for when grilling starts", async () => {
    const { ports } = await grilledOrder();

    const prompt = ports.agentRunner.runs[0]!.request.prompt;
    expect(prompt).toMatch(/^\/mattpocock-skills:grill-with-docs Add a dark mode toggle\n/);
    expect(prompt).toMatch(/3 to 10 .*Holdout Scenarios/);
    expect(prompt).toContain("<holdout-scenarios>");
  });

  it("aren't kept unless there are 3 to 10, and still never reach the conversation", async () => {
    const { ports, order } = await grilledOrder(SCENARIOS.slice(0, 2));

    expect(order().holdout).toBeUndefined();
    expect(await ports.brainStore.list("holdout")).toEqual([]);
    const said = order().conversation.map((message) => message.text).join("\n");
    expect(said).toContain("Holdout Scenarios");
    for (const scenario of SCENARIOS) expect(said).not.toContain(scenario);
  });
});

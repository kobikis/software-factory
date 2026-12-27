import { createFakePorts, type FakePorts } from "../fakes/index.ts";
import { isReadinessLine } from "./readiness.ts";
import { createForeman, type Foreman, type ForemanEvent, type SpecGateItem } from "../index.ts";

/**
 * What the small Order tests share (spec #301, ADR-0026): a plan as its
 * grilling PM writes it, and a Foreman with an Order whose PM is at work.
 * Only for this package's own tests, so `testing/index.ts` leaves it out.
 */

export const REPO = "kobikis/example-app";
export const SPEC = "# Dark mode toggle\n\nA toggle in the header switches every page to a dark theme.\n\n## Out of scope\n\nFollowing the system's setting.";
export const TICKET = {
  key: "T1",
  title: "Header toggle",
  body: "A toggle in the header.\n\n- [ ] Every page turns dark.",
  roles: ["frontend", "backend"],
  risk: "medium",
  areas: ["ui"],
  touches: ["src/header/**"],
};
export const SCENARIOS = [
  "A visitor who switches to dark mode still sees it after reloading the page.",
  "A visitor whose system prefers dark colours sees the light theme on their first visit.",
  "Switching themes never loses text typed into an open form.",
];
export const holdouts = (scenarios: unknown = SCENARIOS) => `<holdout-scenarios>${JSON.stringify(scenarios)}</holdout-scenarios>`;
export const HOLDOUTS = holdouts();

export const json = (value: unknown) => ["```json", JSON.stringify(value, null, 2), "```"].join("\n");
export const plan = (spec = SPEC, tickets: unknown = [TICKET]) => ["<small-order>", spec, "", json(tickets), "</small-order>"].join("\n");
/** A grilling PM's last message: its words, then the blocks it ends with. */
export const ending = (...parts: string[]) => ["That's everything I need.", "", ...parts].join("\n");
/** The last message of a grilling PM that plans its Order as a small one. */
export const SMALL = ending(plan(), HOLDOUTS);

export interface Factory {
  readonly ports: FakePorts;
  readonly foreman: Foreman;
  readonly events: ForemanEvent[];
}

export function factory(ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") })): Factory {
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

/** What a test asks of one of the factory's Orders, and does to it. */
export function follow(context: Factory, orderId: string) {
  const { ports, foreman } = context;
  const order = () => foreman.orders().find((candidate) => candidate.id === orderId)!;
  const gate = () => foreman.inbox().find((item): item is SpecGateItem => item.kind === "SpecGate" && item.orderId === orderId);
  const pmPrompts = () => ports.agentRunner.runs.filter((run) => run.request.role === "pm").map((run) => run.request.prompt);
  const finish = (message: string) => ports.agentRunner.finish(ports.agentRunner.runs.at(-1)!.runId, message);
  const approve = (capUsd?: number) =>
    foreman.execute({ type: "ResolveInboxItem", itemId: gate()!.id, decision: "approve", from: "ui", ...(capUsd !== undefined && { capUsd }) });
  const reject = (comment = "Follow the system too.") => foreman.execute({ type: "ResolveInboxItem", itemId: gate()!.id, decision: "reject", comment, from: "ui" });
  const said = () => order().conversation.filter((message) => !isReadinessLine(message.text)).map((message) => `${message.author}: ${message.text}`);
  /** The Order's Tickets on the tracker, its spec apart. */
  const published = () => ports.tracker.listTickets({ labels: [`order:${orderId}`] });
  return { ...context, orderId, order, gate, pmPrompts, finish, approve, reject, said, published };
}

export type Followed = ReturnType<typeof follow>;

/** An Order whose grilling PM is at work. */
export async function grilling(targetRepos: readonly string[] = [REPO], context = factory()): Promise<Followed> {
  await context.foreman.ready();
  const started = await context.foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepos });
  if (!started.ok) throw new Error(started.error);
  return follow(context, started.orderId);
}

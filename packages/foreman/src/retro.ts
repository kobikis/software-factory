import { BRAIN_PATHS } from "./brain.ts";
import type { BrainChanges } from "./brain-changes.ts";
import type { ForemanEvent } from "./events.ts";
import { readHoldoutPage, withholdScenarioText, type HoldoutScenario } from "./holdout.ts";
import { holdoutSuitePath, readHoldoutSuite, withScenariosInSuite } from "./holdout-suite.ts";
import type { BrainChangeItem, InboxItem } from "./inbox.ts";
import type { ConversationMessage, OrderView, RunView, Surface } from "./orders.ts";
import type { BrainStore, Cost, ForemanPorts, RepoPullRequest } from "./ports/index.ts";
import { skillPrompt } from "./skills.ts";

/** The Role a Retro Run applies. It runs on the PM's model. */
export const RETRO_ROLE = "retro";

/** The files a repo lesson goes to when it names none: the repo's agent instructions, the first that exists. */
export const AGENT_INSTRUCTIONS = ["CLAUDE.md", "AGENTS.md"] as const;

/** What the Retro needs from the Foreman it runs in. */
export interface RetroDeps {
  readonly ports: ForemanPorts;
  /** The Brain as the Foreman writes it, with closed Dossiers guarded. */
  readonly brain: BrainStore;
  readonly brainChanges: BrainChanges;
  /** The Order as it is now. */
  current(orderId: string): OrderView;
  save(order: OrderView): OrderView;
  emit(event: ForemanEvent): Promise<void>;
  now(): string;
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
  inbox(): readonly InboxItem[];
  /** Starts the Retro Run when the Order may start Runs (caps, plan limits, Coding Hours). Undefined if it couldn't start. */
  startRun(order: OrderView, request: { readonly role: string; readonly prompt: string; readonly readOnly: true }): Promise<string | undefined>;
  startWhenAllowed(order: OrderView, start: () => Promise<void>): Promise<void>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function usd(cost: Cost | undefined): string {
  return `$${(cost?.estimatedUsd ?? 0).toFixed(2)}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The Run as one line of the record: who, on what, how it ended, and what it cost. */
function runLine(run: RunView): string {
  const who = `${run.role.toUpperCase()}${run.reviewer ? " Reviewer" : ""}`;
  const on = run.ticketId === undefined ? "" : ` on #${run.ticketId}${run.attempt !== undefined ? ` (attempt ${run.attempt})` : ""}`;
  const verdict = run.verdict === undefined ? "" : `, ${run.verdict === "Passed" ? "passed" : "requested changes"}`;
  const failure = run.failure === undefined ? "" : `: ${run.failure}`;
  return `- ${run.id} ${who}${on}: ${run.status}${verdict}${failure} (${usd(run.cost)})`;
}

/** The Order's Tickets, one line each. */
function ticketLines(order: OrderView): string[] {
  if (order.tickets.length === 0) return ["None."];
  return order.tickets.map((ticket) => {
    const attempts = order.runs.filter((run) => run.ticketId === ticket.id && !run.reviewer).length;
    const parts = [
      ticket.state,
      plural(attempts, "Implementer Run"),
      plural(ticket.commits?.length ?? 0, "commit"),
      ...(ticket.fixesVerifyingRound !== undefined ? [`fixes Verifying round ${ticket.fixesVerifyingRound}`] : []),
      usd(ticket.cost),
    ];
    return `- #${ticket.id} ${ticket.title} (${ticket.roles.join(", ")}): ${parts.join(", ")}`;
  });
}

function costLines(order: OrderView): string[] {
  const { total, byRole } = order.cost;
  return [
    `- Total: ${usd(total)} estimated (${total.inputTokens} input tokens, ${total.outputTokens} output tokens)`,
    ...byRole.map(({ role, cost }) => `- ${role.toUpperCase()}: ${usd(cost)}`),
  ];
}

/** Each Verifying round's score. The scenarios themselves never leave the Verifier. */
function roundSummaries(order: OrderView): string[] {
  const rounds = order.holdout?.rounds ?? [];
  if (rounds.length === 0) return ["None."];
  return rounds.map((round) => {
    if (!round.results) return `- Round ${round.number}: no verdict`;
    const passed = round.results.filter((result) => result.passed).length;
    return `- Round ${round.number}: ${passed} of ${round.results.length} Holdout Scenarios passed`;
  });
}

/**
 * The Retro Run's prompt. The retro skill normally reads the session's logs,
 * which aren't in the sandbox, so the Order's record is given instead, with
 * the Dossier in the Brain for the rest. It never carries a Holdout Scenario.
 */
export function retroPrompt(order: OrderView): string {
  return [
    skillPrompt("retro", `the Software Factory Order "${order.request}" on ${order.targetRepo}`),
    "",
    `The owner just merged this Order into main. Its Runs' sessions aren't on this machine, so your primary sources are the Order's record below${order.dossier ? `, its Dossier in the Brain at ${order.dossier} (read it with read_brain_page; it starts with the grilling transcript)` : ""} and its Tickets on the tracker.`,
    "You are read-only: don't change, commit or push anything. The owner isn't watching, so don't ask questions.",
    "",
    "## The Order's record",
    "",
    `- Request: ${order.request}`,
    `- Target Repo: ${order.targetRepo}`,
    ...(order.spec ? [`- Spec: ${order.spec.title} (${order.spec.url})`] : []),
    "",
    "### Tickets",
    ...ticketLines(order),
    "",
    "### Runs",
    ...order.runs.map(runLine),
    "",
    "### Verifying",
    ...roundSummaries(order),
    "",
    "### Cost",
    ...costLines(order),
    "",
    "## Lessons",
    "",
    "Propose each improvement worth keeping as a lesson, one block each in your final message:",
    '<brain-proposal>{"kind": "lesson", "scope": "repo", "title": "…", "text": "markdown"}</brain-proposal>',
    `Use "scope": "repo" for a lesson about ${order.targetRepo} alone: the owner gets it as a pull request against the repo's agent instructions (${AGENT_INSTRUCTIONS.join(" or ")}). Add "path": "<a markdown file in the repo>", e.g. "CODING_STANDARDS.md", to target another file instead.`,
    'Use "scope": "factory" for a lesson about how the factory works across repos: it is kept in the Brain.',
    "The owner approves or rejects each one.",
    "",
    "End with the retro as your final message: the candidates in order of severity, in markdown. It is kept in the Order's Dossier.",
  ].join("\n");
}

/**
 * After the merge Gate merges: a Retro Run on Matt Pocock's retro skill
 * proposes lessons, which wait in the Inbox (ADR-0003). When it ends, the
 * Order's Dossier gets its final sections and is closed for good, the Order's
 * Holdout Scenarios join its Target Repo's Holdout Suite, and the Order closes.
 */
export function createRetro(deps: RetroDeps) {
  const { ports, brain } = deps;
  /** The Retro Runs, by the Order each works for. */
  const retroRuns = new Map<string, string>();

  /** The Order merged: its Retro Run starts as soon as the Order may start Runs. */
  async function start(orderId: string): Promise<void> {
    await deps.startWhenAllowed(deps.current(orderId), async () => {
      const order = deps.current(orderId);
      if (order.phase !== "Retro") return;
      const runId = await deps.startRun(order, { role: RETRO_ROLE, prompt: retroPrompt(order), readOnly: true });
      if (runId === undefined) {
        await close(orderId, "The Retro Run couldn't start, so there is no retro.");
        return;
      }
      retroRuns.set(runId, orderId);
    });
  }

  /** True if the Run is a Retro Run. */
  function owns(runId: string): boolean {
    return retroRuns.has(runId);
  }

  /** The Retro Run finished: what it said is the retro. */
  async function finished(orderId: string, runId: string, summary: string): Promise<void> {
    retroRuns.delete(runId);
    await close(orderId, summary === "" ? "The Retro Run finished without a retro." : summary);
  }

  /** The Retro Run failed or stalled. A retro isn't worth holding the Order open for: it closes without one. */
  async function failed(orderId: string, runId: string, reason: string): Promise<void> {
    retroRuns.delete(runId);
    await close(orderId, `The Retro Run failed: ${reason}`);
  }

  /** The Retro Run hit the plan's usage limit: it starts again from scratch once Runs may start. */
  async function restart(orderId: string, runId: string): Promise<void> {
    retroRuns.delete(runId);
    await start(orderId);
  }

  /** The Order's own Holdout Scenarios and the suite scenarios its Verifying rounds checked, read from the Brain. */
  async function scenariosOf(order: OrderView): Promise<{ own: readonly HoldoutScenario[]; all: readonly HoldoutScenario[] }> {
    try {
      const own = order.holdout ? readHoldoutPage((await ports.brainStore.read(order.holdout.path)) ?? "") : [];
      const suite = readHoldoutSuite(await ports.brainStore.read(holdoutSuitePath(order.targetRepo)));
      return { own, all: [...own, ...suite] };
    } catch (error) {
      console.error(`Foreman could not read the Holdout Scenarios of Order ${order.id}`, error);
      return { own: [], all: [] };
    }
  }

  /** Ends the Order: the Dossier's final sections, then the Holdout Suite, then the Dossier closes and so does the Order. */
  async function close(orderId: string, retro: string): Promise<void> {
    const order = deps.current(orderId);
    if (order.phase !== "Retro") return;
    const { own, all } = await scenariosOf(order);
    await finishDossier(order, retro, all);
    const joined = await growSuite(order, own);
    const pullRequest = order.mergeGate?.pullRequest;
    await deps.brainChanges.closeDossierOf(
      deps.current(orderId),
      pullRequest ? `Merged into main with PR #${pullRequest.number} (${pullRequest.url}); closed` : "Closed",
    );
    const closed = deps.save({ ...deps.current(orderId), phase: "Closed" });
    await deps.emit({ type: "OrderPhaseChanged", at: deps.now(), order: closed });
    const suite = joined > 0 ? ` ${plural(joined, "Holdout Scenario")} joined the Holdout Suite of ${order.targetRepo}.` : "";
    await deps.post(closed, { author: "Factory", text: `Order closed. Its Dossier is final and frozen.${suite}` });
  }

  /** Appends the Dossier's final sections in one commit: Tickets, decisions, Run outcomes, Verifying evidence, Cost and the retro. */
  async function finishDossier(order: OrderView, retro: string, scenarios: readonly HoldoutScenario[]): Promise<void> {
    if (order.dossier === undefined) return;
    try {
      const page = await brain.read(order.dossier);
      if (page === undefined) return;
      const sections = [
        "## Tickets",
        "",
        ...ticketLines(order),
        "",
        "## Decisions",
        "",
        ...(await decisionLines(order)),
        "",
        "## Run outcomes",
        "",
        ...order.runs.map(runLine),
        "",
        "## Verifying rounds",
        "",
        ...verifyingLines(order, scenarios),
        "## Cost",
        "",
        ...costLines(order),
        "",
        "## Retro",
        "",
        // An agent's words can't quote a Holdout Scenario into a page agents can search.
        withholdScenarioText(retro.trim(), scenarios),
        "",
      ];
      await brain.commit({
        message: `Finish the Dossier for "${order.request}": Tickets, decisions, Run outcomes, evidence, Cost and retro`,
        pages: [{ path: order.dossier, content: `${page.trimEnd()}\n\n${sections.join("\n")}` }],
      });
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't finish the Order's Dossier: ${errorText(error)}` });
    }
  }

  /** The decisions recorded for the Order: decision pages that link to its Dossier, and proposals still waiting. */
  async function decisionLines(order: OrderView): Promise<string[]> {
    const lines: string[] = [];
    const dossierFile = order.dossier!;
    for (const path of await brain.list(BRAIN_PATHS.decisions)) {
      if (path === `${BRAIN_PATHS.decisions}/index.md`) continue;
      const page = (await brain.read(path)) ?? "";
      if (!page.includes(`](../${dossierFile})`)) continue;
      const title = /^# (.+)$/m.exec(page)?.[1] ?? path;
      lines.push(`- [${title}](../${path})`);
    }
    for (const item of deps.inbox()) {
      if (item.kind !== "BrainChange" || item.orderId !== order.id) continue;
      lines.push(`- Waiting for the owner: ${item.title}`);
    }
    return lines.length > 0 ? lines : ["None besides the spec Gate and the merge Gate."];
  }

  /** Each Verifying round's verdicts with their evidence. Any quote of a scenario is withheld, as this page is searchable. */
  function verifyingLines(order: OrderView, scenarios: readonly HoldoutScenario[]): string[] {
    const rounds = order.holdout?.rounds ?? [];
    if (rounds.length === 0) return ["None.", ""];
    return rounds.flatMap((round) => {
      if (!round.results) return [`### Round ${round.number}: no verdict`, ""];
      const passed = round.results.filter((result) => result.passed).length;
      return [
        `### Round ${round.number}: ${passed} of ${round.results.length} Holdout Scenarios passed`,
        "",
        ...round.results.map((result) => {
          const fix = result.fixTicketId === undefined ? "" : ` Fix Ticket #${result.fixTicketId}.`;
          return `- ${result.scenarioId}: ${result.passed ? "passed" : "failed"}. ${withholdScenarioText(result.evidence, scenarios)}${fix}`;
        }),
        "",
      ];
    });
  }

  /** The Order's scenarios that passed its last Verifying round join its Target Repo's Holdout Suite. Returns how many joined. */
  async function growSuite(order: OrderView, own: readonly HoldoutScenario[]): Promise<number> {
    const last = [...(order.holdout?.rounds ?? [])].reverse().find((round) => round.results)?.results ?? [];
    const passing = own.filter((scenario) => last.some((result) => result.scenarioId === scenario.id && result.passed));
    if (passing.length === 0) return 0;
    try {
      const { page, added } = withScenariosInSuite(await brain.read(holdoutSuitePath(order.targetRepo)), order, passing);
      if (added === 0) return 0;
      await brain.commit({ message: `Add ${plural(added, "Holdout Scenario")} from "${order.request}" to the Holdout Suite of ${order.targetRepo}`, pages: [page] });
      return added;
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't add the Order's Holdout Scenarios to the Holdout Suite: ${errorText(error)}` });
      return 0;
    }
  }

  /**
   * The owner approved a repo lesson: it is written into the Target Repo's
   * agent instructions (or the file it names) on a branch of its own, and
   * proposed as a pull request for the owner to merge. Throws if it can't be.
   */
  async function proposeRepoLesson(item: BrainChangeItem, approval: { readonly at: string; readonly from: Surface }): Promise<RepoPullRequest> {
    const { proposal } = item;
    if (proposal.kind !== "lesson") throw new Error("Only a lesson goes to a Target Repo.");
    const order = deps.current(item.orderId);
    const path = proposal.path ?? (await instructionsFile(order.targetRepo));
    const existing = (await ports.repoHost.readFile(order.targetRepo, path)) ?? "";
    const section = `## Lesson: ${proposal.title}\n\n${proposal.text.trim()}\n`;
    const content = existing.trim() === "" ? section : `${existing.trimEnd()}\n\n${section}`;
    const branch = `factory/order-${order.id.slice(0, 8)}/lesson-${item.id.slice(0, 8)}`;
    await ports.repo.commitFiles(order.targetRepo, { branch, message: `Add a lesson: ${proposal.title}`, files: { [path]: content } });
    const pullRequest = await ports.repoHost.proposeBranch({
      targetRepo: order.targetRepo,
      branch,
      title: `Lesson: ${proposal.title}`,
      body: [
        proposal.text.trim(),
        "",
        `From the retro of the Order "${order.request}", approved ${approval.at}. Adds it to \`${path}\`.`,
        "",
        "Opened by the Software Factory. Only the owner merges it.",
      ].join("\n"),
    });
    await deps.post(deps.current(order.id), {
      author: "Factory",
      text: `Opened PR #${pullRequest.number} on ${order.targetRepo} with the lesson "${proposal.title}".`,
      from: approval.from,
    });
    return pullRequest;
  }

  /** The repo's agent instructions: CLAUDE.md or AGENTS.md, whichever it has, else a new CLAUDE.md. */
  async function instructionsFile(targetRepo: string): Promise<string> {
    for (const path of AGENT_INSTRUCTIONS) {
      if (await ports.repoHost.hasFiles(targetRepo, [path])) return path;
    }
    return AGENT_INSTRUCTIONS[0];
  }

  /** After a restart, for an Order in Retro: its Retro Run starts unless one is still at work. */
  async function recover(orderId: string): Promise<void> {
    const order = deps.current(orderId);
    if (order.phase !== "Retro") return;
    const active = order.runs.some(
      (run) => retroRuns.get(run.id) === orderId && (run.status === "Running" || run.status === "WaitingOnOwner"),
    );
    if (active) return;
    for (const [runId, owner] of [...retroRuns]) if (owner === orderId) retroRuns.delete(runId);
    await start(orderId);
  }

  return {
    start,
    owns,
    finished,
    failed,
    restart,
    recover,
    proposeRepoLesson,
    /** What to keep across a restart: which Runs are Retro Runs, and whose. */
    snapshot(): RetroState {
      return { runs: [...retroRuns] };
    },
    restore(state: RetroState): void {
      for (const [runId, orderId] of state.runs) retroRuns.set(runId, orderId);
    },
  };
}

export type Retro = ReturnType<typeof createRetro>;

/** The Retro's part of the factory's checkpoint. */
export interface RetroState {
  /** Each Retro Run and the Order it works for. */
  readonly runs: readonly (readonly [string, string])[];
}

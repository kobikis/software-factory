import type { ForemanContext } from "./context.ts";
import { FINISH_CHECK_HOOK, FINISH_CHECK_HOOK_PATH, FINISH_CHECK_SETTINGS, FINISH_CHECK_SETTINGS_PATH } from "./finish-check-hook.ts";
import { repoPageHeader, repoPagePath } from "./dossier.ts";
import { deliveredText, isDelivered, pullRequestName } from "./delivered-branches.ts";
import { ONBOARDING_DELIVERED_BRANCH } from "./branches.ts";
import type { InboxResolution, OnboardingItem } from "./inbox.ts";
import { isLocalRepo } from "./target-repos.ts";
import { ORIGIN_NAMES, type OrderView, type Surface } from "./orders.ts";
import type { BrainPage, ForemanPorts, RepoPullRequest, RunEvent } from "./ports/index.ts";
import { testCommand } from "./run-recipe.ts";
import { SANDBOX_NPM_GUARDS } from "./sandbox-npm.ts";
import { SKILLS_PLUGIN, skillPrompt } from "./skills.ts";
import { errorText } from "./text.ts";

import { ONBOARDING_ROLE } from "./phase-roles.ts";

export { ONBOARDING_ROLE };

/**
 * What Onboarding adds to a Target Repo, by the role each file plays. The
 * skills config is what `setup-matt-pocock-skills` writes (plus an
 * `## Agent skills` block in CLAUDE.md or AGENTS.md).
 */
export const ONBOARDING_FILES = {
  skillsConfig: "docs/agents/issue-tracker.md",
  sandboxImage: ".sandcastle/Dockerfile",
  agentMap: "docs/agents/agent-map.md",
  runRecipe: "docs/agents/run-recipe.md",
} as const;

/**
 * The sandbox image definition every Target Repo starts from, and the image
 * the factory runs Onboarding in before a repo has its own. It is Sandcastle's
 * Claude Code template plus Matt Pocock's skills plugin, installed for the
 * `agent` user at build time, so `/mattpocock-skills:*` prompts expand inside
 * every Run, the finish-check Stop hook (finish-check-hook.ts) and the npm supply-chain guards (sandbox-npm.ts). Keep it in step with packages/agent-runner-sandcastle/sandbox/Dockerfile.
 */
export const SANDBOX_DOCKERFILE = `# syntax=docker/dockerfile:1
FROM node:22-bookworm

# Install system dependencies
RUN apt-get update && apt-get install -y \\
  git \\
  curl \\
  jq \\
  && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \\
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \\
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \\
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \\
  && apt-get update && apt-get install -y gh \\
  && rm -rf /var/lib/apt/lists/*

# Playwright with Chromium and its system libraries: the Verifier exercises the
# booted app with throwaway Playwright scripts, which require("playwright") from any folder.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright NODE_PATH=/usr/local/lib/node_modules
RUN npm install -g playwright@1.65.2 \\
  && playwright install --with-deps chromium \\
  && chmod -R a+rX /ms-playwright \\
  && rm -rf /var/lib/apt/lists/*

# The factory's finish check: a Claude Code Stop hook that won't let an Implementer finish while the
# repo's tests fail. Root-owned managed settings, which a repo's own .claude/settings.json can't disable.
COPY <<'FINISH_CHECK_HOOK' ${FINISH_CHECK_HOOK_PATH}
${FINISH_CHECK_HOOK}FINISH_CHECK_HOOK
COPY <<'FINISH_CHECK_SETTINGS' ${FINISH_CHECK_SETTINGS_PATH}
${FINISH_CHECK_SETTINGS}FINISH_CHECK_SETTINGS

${SANDBOX_NPM_GUARDS}
# This repo's own toolchain (language runtimes, system packages) goes here.

# --- Sandbox hardening: keep this block after every root install ---
# tini runs as PID 1 and reaps the agent's orphaned processes, as \`docker run --init\` would (Sandcastle can't pass
# --init). util-linux's setpriv sets no_new_privs on every command the factory runs in the sandbox.
RUN apt-get update && apt-get install -y --no-install-recommends tini util-linux \\
  && rm -rf /var/lib/apt/lists/*
# No setuid or setgid binaries: no Run needs one (the agent never uses su, sudo or newgrp, and Playwright starts
# Chromium without its setuid sandbox), and the build fails if one is left.
RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} + \\
  && test -z "$(find / -xdev -perm /6000 -type f)"
# --- End of sandbox hardening ---

# Build-args for UID/GID alignment: sandcastle docker build-image
# defaults these to the host user's UID/GID so image-built files
# and bind-mounted files share an owner without runtime chown.
ARG AGENT_UID=1000
ARG AGENT_GID=1000

# Rename the base image's "node" user to "agent" and align UID/GID.
RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node
USER \${AGENT_UID}:\${AGENT_GID}

# Install Claude Code CLI
RUN curl -fsSL https://claude.ai/install.sh | bash

# Add Claude to PATH
ENV PATH="/home/agent/.local/bin:$PATH"

# Matt Pocock's skills: every factory Run starts with a /${SKILLS_PLUGIN}:<skill> prompt.
# Installed for the agent user, so Claude Code loads the plugin in every session.
RUN claude plugin marketplace add mattpocock/skills \\
  && claude plugin install ${SKILLS_PLUGIN}@mattpocock

WORKDIR /home/agent

# In worktree sandbox mode, Sandcastle bind-mounts the git worktree at the sandbox repo dir
# and overrides the working directory to it at container start. tini is PID 1 (see "Sandbox hardening").
ENTRYPOINT ["/usr/bin/tini", "--", "sleep", "infinity"]
`;

/** How an Onboarding Run says the repo has no tests yet, so its Run Recipe has no Test section. */
const NO_TESTS_MARK = "<no-tests/>";

/** What the owner is told when Onboarding wrote no Test section. */
const NO_TESTS_NOTE = "No tests yet, so there's no Test section; the factory will propose one once there are tests.";

/**
 * The Onboarding Run's summary, without its no-tests mark, and with a note
 * for the owner when the repo has no tests to run. The Run Recipe on the
 * Onboarding branch decides (`runnable`); the mark is only a hint, for when
 * that recipe couldn't be read.
 */
function withTestsNote(summary: string, runnable: boolean | undefined): string {
  const said = summary.replaceAll(NO_TESTS_MARK, "").trim();
  if (runnable ?? !summary.includes(NO_TESTS_MARK)) return said;
  return said === "" ? NO_TESTS_NOTE : `${said}\n\n${NO_TESTS_NOTE}`;
}

/** The owner turned down an earlier Onboarding PR. */
export interface OnboardingRejection {
  readonly comment: string;
  readonly pullRequest?: RepoPullRequest;
}

/**
 * The prompt for an Onboarding Run. Nobody watches the Run live and the owner
 * reviews everything as one pull request, so the setup skill's questions are
 * answered up front.
 */
export function onboardingPrompt(targetRepo: string, rejection?: OnboardingRejection): string {
  const lines = [
    skillPrompt("setup-matt-pocock-skills", targetRepo),
    "",
    `You are onboarding ${targetRepo} as a Target Repo of the Software Factory. The owner reviews everything you write as one pull request, so don't stop to confirm drafts. Take these answers as given:`,
    isLocalRepo(targetRepo)
      ? "- Issue tracker: local Markdown files. The factory keeps this repo's issues itself, outside the repo, so write no issue files."
      : "- Issue tracker: GitHub, this repo's GitHub Issues.",
    "- Triage labels: keep the five defaults. Don't create labels on GitHub; the factory creates them when it first uses them.",
    "- Domain docs: single-context (GLOSSARY.md and docs/adr/ at the repo root).",
    "- If neither CLAUDE.md nor AGENTS.md exists, create CLAUDE.md.",
    "",
    "Then also write:",
    `1. \`${ONBOARDING_FILES.sandboxImage}\`, the sandbox image definition every Run of this repo works in. Start from the template below and add only what this repo needs to build and test it (language runtimes, system packages). Keep the Claude Code and skills plugin steps: every Run starts with a \`/${SKILLS_PLUGIN}:\` prompt, which fails without the plugin. Keep the finish-check steps (its hook and managed settings) and the supply-chain guards block exactly as they are. Add \`.sandcastle/.gitignore\` ignoring \`logs/\` and \`worktrees/\`. Never create \`.sandcastle/.env\` or \`.sandcastle/.env.example\` (ignore \`sandcastle init\` advice to put GH_TOKEN there): the factory passes every Run's secrets itself, from the Run Recipe's Required secrets, and refuses to run a repo whose clone has \`.sandcastle/.env\`.`,
    `2. \`${ONBOARDING_FILES.agentMap}\`, a short agent map (under 60 lines): what the repo is, where its main code, tests and docs live, the commands to install, build, test and lint it, and anything an agent must not touch.`,
    `3. \`${ONBOARDING_FILES.runRecipe}\`, a draft Run Recipe: how to boot, seed and health-check the app so a Verifier can exercise it. Use these sections: \`## Boot\` (commands that start the app from a fresh clone inside the sandbox, and the port it listens on), \`## Seed\` (commands that load dev data, or "None"), \`## Health check\` (a command or URL that succeeds only once the app is ready, and how long to wait), \`## Required secrets\` (one bullet per environment variable the app needs, starting with its name in backticks, then what it is for and where a dev or test value comes from; never a real value; "None" if it needs none. The factory injects each into Runs from the host's secret store) and \`## Test\` (the one command that runs the repo's tests from a fresh clone inside the sandbox, installing what it needs, in a \`sh\` code block, then a line "Time limit: <n> minutes" if it needs more than 10, at most 15. Before an Implementer may finish a Ticket, the factory's finish check runs it and keeps the agent working while it fails. If the repo has no tests yet, leave \`## Test\` out and end your final message with \`${NO_TESTS_MARK}\` on a line of its own: the factory tells the owner, and proposes a Test section once an Order adds tests).`,
    "   Installing packages in Boot and Test: the image's npm runs no dependency's install scripts and installs no version published under 3 days ago. If the repo needs a package's install script (a native module, say), run `npm rebuild --ignore-scripts=false <package>` after installing, for that package only, and say why in the Run Recipe; never turn install scripts back on for every package. For Python, use `pip install --only-binary :all:` (wheels only, so no package's build script runs at install); a package with no wheel gets `--no-binary <package>` and a line saying why.",
    "4. Link the agent map and the Run Recipe from the `## Agent skills` block.",
    "",
    "Commit everything on the current branch. Don't push and don't open a pull request: the factory does both. If the repo already has all of this, change nothing.",
    "End with a short summary of what you found and what you wrote; it becomes the pull request's description.",
    "",
    "The sandbox image template:",
    "```dockerfile",
    SANDBOX_DOCKERFILE.trimEnd(),
    "```",
  ];
  if (rejection) {
    const where = rejection.pullRequest ? ` (${rejection.pullRequest.url})` : "";
    lines.push(
      "",
      `The owner rejected the previous Onboarding${where}, saying:`,
      rejection.comment,
      "",
      "You start again from the default branch. Redo the Onboarding with that in mind.",
    );
  }
  return lines.join("\n");
}

const ONBOARDING_HEADING = "## Onboarding";
const SURFACE_NAMES = { slack: "Slack", ui: "UI" } as const;

/** True if a Target Repo's Brain page records that the repo was onboarded. */
export function recordsOnboarding(page: string): boolean {
  return page.split("\n").some((line) => line.trimEnd() === ONBOARDING_HEADING);
}

/** How an Onboarding ended, as the repo's Brain page records it. */
export interface OnboardingRecord {
  readonly targetRepo: string;
  /** The owner's approval on a Surface; none when the factory saw them merge the Delivered branch themselves. */
  readonly approval: InboxResolution;
  /** The merged Onboarding PR or Delivered branch; none when the repo already had everything. */
  readonly pullRequest?: RepoPullRequest;
}

/**
 * The Target Repo's Brain page with its Onboarding recorded. The section links
 * to the files in the repo rather than copying them (a Local repo's are named,
 * as they live only in the owner's folder), and sits above the Dossiers, which
 * are appended at the end of the page. A repeat Onboarding replaces the section.
 */
export function recordOnboarding(existing: string | undefined, record: OnboardingRecord): BrainPage {
  const { targetRepo, approval, pullRequest } = record;
  const local = isLocalRepo(targetRepo);
  const file = (label: string, path: string, kind = "blob") =>
    local ? `\`${path}\`` : `[${label}](https://github.com/${targetRepo}/${kind}/HEAD/${path})`;
  const how = pullRequest ? `through ${pullRequestName(pullRequest, "markdown")}` : "as it already was";
  const by = approval.from === undefined ? "merged by the owner" : `approved via ${ORIGIN_NAMES[approval.from]}`;
  const section = [
    ONBOARDING_HEADING,
    "",
    `Onboarded ${approval.at.slice(0, 10)} ${how}, ${by}.`,
    "",
    `- Skills config: ${file("docs/agents/", "docs/agents", "tree")}`,
    `- Sandbox image definition: ${file(ONBOARDING_FILES.sandboxImage, ONBOARDING_FILES.sandboxImage)}`,
    `- Agent map: ${file(ONBOARDING_FILES.agentMap, ONBOARDING_FILES.agentMap)}`,
    `- Run Recipe: ${file(ONBOARDING_FILES.runRecipe, ONBOARDING_FILES.runRecipe)}`,
    "",
  ];
  const lines = (existing ?? `${repoPageHeader(targetRepo)}## Dossiers\n\n`).split("\n");
  const start = lines.findIndex((line) => line.trimEnd() === ONBOARDING_HEADING);
  if (start !== -1) {
    const next = lines.findIndex((line, index) => index > start && line.startsWith("## "));
    lines.splice(start, (next === -1 ? lines.length : next) - start, ...section);
  } else {
    const dossiers = lines.findIndex((line) => line.trimEnd() === "## Dossiers");
    if (dossiers === -1) lines.push("", ...section);
    else lines.splice(dossiers, 0, ...section);
  }
  return { path: repoPagePath(targetRepo), content: lines.join("\n") };
}

/** The Onboarding PR's description: what it adds, then what the Run said about it. */
function pullRequestBody(targetRepo: string, summary: string): string {
  return [
    `Onboards ${targetRepo} as a Target Repo of the Software Factory. Approving it in the factory's Inbox merges it, and the repo's waiting Orders go on to grilling.`,
    "",
    `- Skills config for Matt Pocock's skills (GitHub tracker, default triage labels, single-context docs)`,
    `- Sandbox image definition: \`${ONBOARDING_FILES.sandboxImage}\``,
    `- Agent map: \`${ONBOARDING_FILES.agentMap}\``,
    `- Run Recipe: \`${ONBOARDING_FILES.runRecipe}\``,
    ...(summary === "" ? [] : ["", "## What the Onboarding Run says", "", summary]),
  ].join("\n");
}

/** What the Onboarding needs from the Foreman. Everything it changes goes through these. */
export interface OnboardingContext
  extends Pick<ForemanContext, "now" | "save" | "emit" | "post" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  readonly ports: ForemanPorts;
  order(id: string): OrderView | undefined;
  orders(): readonly OrderView[];
  /** Starts a Run for one of the Order's phases. Returns the Order with the Run last, or undefined if it couldn't start. */
  startRun(order: OrderView, role: string, prompt: string): Promise<OrderView | undefined>;
  /** Starts a Run for the Order now, or holds it while the Order may not start Runs (its cap, the monthly ceiling). */
  startWhenAllowed(order: OrderView, start: () => Promise<void>): Promise<void>;
  /** Onboarding is over for this Order: on to grilling. */
  startGrilling(order: OrderView): Promise<void>;
}

/**
 * Onboarding: the one-time preparation that makes a repo a Target Repo.
 *
 * A Target Repo counts as onboarded when its Brain page records an Onboarding
 * (`## Onboarding`), or when its default branch already has the skills config,
 * the sandbox image definition, the agent map and the Run Recipe (a repo
 * onboarded by hand). Otherwise a new Order waits in the Onboarding phase while
 * one Onboarding Run prepares the repo; its work becomes one pull request that
 * waits in the Inbox. Approving merges it, records it on the Brain page, and
 * sends every Order waiting on the repo on to grilling. Rejecting closes the
 * PR and starts a fresh Onboarding Run with the owner's comment.
 */
export interface Onboarding {
  /** Holds a new Order in Onboarding if its Target Repo isn't onboarded yet. True if it now waits. */
  admit(order: OrderView): Promise<boolean>;
  /** True for an Onboarding Run. */
  owns(runId: string): boolean;
  /** An Onboarding Run finished: its branch becomes the Onboarding PR, waiting in the Inbox. */
  runFinished(order: OrderView, event: Extract<RunEvent, { type: "RunFinished" }>): Promise<void>;
  /** The owner's decision on an Onboarding Inbox item. */
  /**
   * The owner's decision on an Onboarding Inbox item. Without a Surface, the
   * factory saw the owner merge the Delivered branch themselves.
   */
  resolve(item: OnboardingItem, decision: { approve: boolean; from?: Surface; comment: string }): Promise<{ error?: string }>;
  /** The Order's Onboarding Run was cut off (by the plan's usage limit): a fresh one starts once the Order may start Runs. */
  restart(order: OrderView): Promise<void>;
  /**
   * The owner's Retry of the Order's failed Onboarding Run: a fresh one starts
   * once the Order may start Runs, unless another Order onboards the repo
   * meanwhile, which this one then waits for. An Order no longer onboarding
   * has nothing to retry.
   */
  retry(order: OrderView): Promise<void>;
  /** The Order was abandoned: its PR closes, and another Order waiting on the repo takes the Onboarding over. */
  abandoned(order: OrderView): Promise<void>;
  /**
   * After a restart, for an Order in Onboarding: if nothing onboards its repo
   * now (no Onboarding Run at work, no Onboarding PR in the Inbox), its
   * Onboarding Run starts again.
   */
  recover(order: OrderView): Promise<void>;
  /** What to keep across a restart: which Runs are Onboarding Runs, and each Order's open Onboarding PR. */
  snapshot(): OnboardingState;
  restore(state: OnboardingState): void;
}

/** Onboarding's part of the factory's checkpoint. */
export interface OnboardingState {
  readonly runs: readonly string[];
  readonly pullRequests: readonly (readonly [string, RepoPullRequest])[];
}

/**
 * True when the Target Repo's Brain page records an Onboarding, or its default
 * branch already has every file Onboarding adds (a repo onboarded by hand).
 */
export async function repoIsOnboarded(ports: Pick<ForemanPorts, "brainStore" | "repoHost">, targetRepo: string): Promise<boolean> {
  const page = await ports.brainStore.read(repoPagePath(targetRepo));
  if (page !== undefined && recordsOnboarding(page)) return true;
  return ports.repoHost.hasFiles(targetRepo, Object.values(ONBOARDING_FILES));
}

export function createOnboarding(context: OnboardingContext): Onboarding {
  const { ports } = context;
  const runs = new Set<string>();
  /** Each Order's open Onboarding PR. */
  const pullRequests = new Map<string, RepoPullRequest>();
  /** Orders whose Onboarding Run waits to start until the Order may start Runs (its cap, the monthly ceiling). */
  const held = new Set<string>();

  const isOnboarded = (targetRepo: string) => repoIsOnboarded(ports, targetRepo);

  /**
   * Whether the Run Recipe the Onboarding leaves the repo with has a runnable
   * Test section: read on the Run's branch, or on the default branch when the
   * Run changed nothing. Undefined when it couldn't be read.
   */
  async function hasRunnableTest(targetRepo: string, event: Extract<RunEvent, { type: "RunFinished" }>): Promise<boolean | undefined> {
    try {
      const recipe =
        event.branch !== undefined && (event.commits?.length ?? 0) > 0
          ? await ports.repo.readFile(targetRepo, event.branch, ONBOARDING_FILES.runRecipe)
          : await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
      return recipe !== undefined && testCommand(recipe) !== undefined;
    } catch (error) {
      console.error(`Foreman could not read the Run Recipe the Onboarding of ${targetRepo} leaves`, error);
      return undefined;
    }
  }

  /** True while an Order is onboarding the repo: its Onboarding Run waits to start or is working, or its PR waits in the Inbox. */
  function inProgress(targetRepo: string): boolean {
    return context.orders().some(
      (order) =>
        order.targetRepo === targetRepo &&
        order.phase === "Onboarding" &&
        (held.has(order.id) ||
          order.runs.some((run) => runs.has(run.id) && (run.status === "Running" || run.status === "WaitingOnOwner")) ||
          context.inbox().some((item) => item.kind === "Onboarding" && item.orderId === order.id)),
    );
  }

  /** Starts the Order's Onboarding Run once the Order may start Runs. */
  async function startOnboardingRunWhenAllowed(order: OrderView, rejection?: OnboardingRejection): Promise<void> {
    held.add(order.id);
    await context.startWhenAllowed(order, () => {
      held.delete(order.id);
      return startOnboardingRun(order, rejection);
    });
  }

  async function startOnboardingRun(order: OrderView, rejection?: OnboardingRejection): Promise<void> {
    const started = await context.startRun(order, ONBOARDING_ROLE, onboardingPrompt(order.targetRepo, rejection));
    if (!started) {
      await context.post(context.order(order.id)!, {
        author: "Factory",
        text: `Couldn't start the Onboarding Run for ${order.targetRepo}.`,
      });
      return;
    }
    const runId = started.runs.at(-1)!.id;
    runs.add(runId);
    await context.emit({ type: "RunStarted", at: context.now(), order: started, runId });
  }

  return {
    async admit(order) {
      let onboarded: boolean;
      try {
        onboarded = await isOnboarded(order.targetRepo);
      } catch (error) {
        console.error(`Foreman could not tell whether ${order.targetRepo} is onboarded; onboarding it`, error);
        onboarded = false;
      }
      if (onboarded) return false;

      const waiting = context.save({ ...context.order(order.id)!, phase: "Onboarding" });
      await context.emit({ type: "OrderPhaseChanged", at: context.now(), order: waiting });
      if (inProgress(order.targetRepo)) {
        await context.post(waiting, {
          author: "Factory",
          text: `Waiting for ${order.targetRepo}'s Onboarding, which another Order started.`,
        });
      } else {
        await startOnboardingRunWhenAllowed(waiting);
      }
      return true;
    },

    owns(runId) {
      return runs.has(runId);
    },

    restart(order) {
      return startOnboardingRunWhenAllowed(order);
    },

    async retry(order) {
      if (order.phase !== "Onboarding") return;
      if (inProgress(order.targetRepo)) {
        await context.post(order, { author: "Factory", text: `Waiting for ${order.targetRepo}'s Onboarding, which another Order started.` });
        return;
      }
      await startOnboardingRunWhenAllowed(order);
    },

    async runFinished(order, event) {
      const summary = withTestsNote(event.summary?.trim() ?? "", await hasRunnableTest(order.targetRepo, event));
      let pullRequest: RepoPullRequest | undefined;
      if (event.branch !== undefined && (event.commits?.length ?? 0) > 0) {
        try {
          pullRequest = await ports.repoHost.proposeBranch({
            targetRepo: order.targetRepo,
            branch: event.branch,
            title: `Onboard ${order.targetRepo} to the Software Factory`,
            body: pullRequestBody(order.targetRepo, summary),
            deliverAs: ONBOARDING_DELIVERED_BRANCH,
          });
        } catch (error) {
          const what = isLocalRepo(order.targetRepo) ? "deliver the Onboarding of" : "open the Onboarding PR for";
          await context.post(order, { author: "Factory", text: `Couldn't ${what} ${order.targetRepo}: ${errorText(error)}` });
          return;
        }
        pullRequests.set(order.id, pullRequest);
      }
      const posted = await context.post(order, {
        author: "Factory",
        text: !pullRequest
          ? `The Onboarding Run found nothing to change in ${order.targetRepo}.`
          : isDelivered(pullRequest)
            ? deliveredText(`the Onboarding of ${order.targetRepo}`, pullRequest.delivered)
            : `Onboarding PR for ${order.targetRepo}: ${pullRequest.url}`,
      });
      await context.openInboxItem({
        kind: "Onboarding",
        orderId: posted.id,
        title: !pullRequest
          ? `Confirm ${order.targetRepo} is onboarded as it is`
          : isDelivered(pullRequest)
            ? `Merge the Onboarding of ${order.targetRepo} (${pullRequestName(pullRequest)}) into ${pullRequest.delivered.defaultBranch}`
            : `Approve onboarding ${order.targetRepo} (merges ${pullRequestName(pullRequest)})`,
        targetRepo: order.targetRepo,
        summary,
        ...(pullRequest && { pullRequest }),
      });
    },

    async resolve(item, { approve, from, comment }) {
      const order = context.order(item.orderId)!;
      if (!approve) {
        await context.closeInboxItem(item, { outcome: "Rejected", ...(from && { from }), comment });
        if (item.pullRequest) {
          pullRequests.delete(order.id);
          try {
            await ports.repoHost.closePullRequest(item.targetRepo, item.pullRequest.number, `Rejected in the factory's Inbox: ${comment}`);
          } catch (error) {
            console.error(`Foreman could not close the rejected Onboarding PR ${item.pullRequest.number}`, error);
          }
        }
        const commented = await context.post(order, { author: "Owner", text: comment, ...(from && { from }) });
        await startOnboardingRunWhenAllowed(commented, { comment, ...(item.pullRequest && { pullRequest: item.pullRequest }) });
        return {};
      }

      // A Delivered branch is the owner's to merge: approving it (Done, or the merge seen) only closes the item.
      if (item.pullRequest && !isDelivered(item.pullRequest)) {
        try {
          await ports.repoHost.mergePullRequest(item.targetRepo, item.pullRequest.number);
        } catch (error) {
          return { error: `Couldn't merge the Onboarding PR #${item.pullRequest.number}: ${errorText(error)}` };
        }
      }
      pullRequests.delete(order.id);
      const approval = await context.closeInboxItem(item, { outcome: "Approved", ...(from && { from }) });
      // A Local repo's clone fetches the owner's main again, so what follows sees the merged Onboarding files.
      if (isLocalRepo(item.targetRepo)) {
        try {
          await ports.localRepos.refresh(item.targetRepo);
        } catch (error) {
          await context.post(context.order(order.id)!, {
            author: "Factory",
            text: `Couldn't refresh the factory's clone of ${item.targetRepo}: ${errorText(error)}`,
          });
        }
      }
      try {
        const page = recordOnboarding(await ports.brainStore.read(repoPagePath(item.targetRepo)), {
          targetRepo: item.targetRepo,
          approval,
          ...(item.pullRequest && { pullRequest: item.pullRequest }),
        });
        await ports.brainStore.commit({ message: `Record the Onboarding of ${item.targetRepo}`, pages: [page] });
      } catch (error) {
        await context.post(context.order(order.id)!, {
          author: "Factory",
          text: `Couldn't record the Onboarding on the Brain: ${errorText(error)}`,
        });
      }
      const waiting = context
        .orders()
        .filter((candidate) => candidate.targetRepo === item.targetRepo && candidate.phase === "Onboarding");
      for (const { id } of waiting) {
        // A failed Onboarding Run's Retry is moot once the repo is onboarded.
        for (const failed of context.inbox().filter((candidate) => candidate.kind === "RunFailed" && candidate.orderId === id && candidate.step === "onboarding")) {
          await context.closeInboxItem(failed, { outcome: "Withdrawn", comment: `${item.targetRepo} is onboarded.` });
        }
        const posted = await context.post(context.order(id)!, {
          author: "Factory",
          text: `${item.targetRepo} is onboarded.`,
          ...(from && { from }),
        });
        await context.startGrilling(posted);
      }
      return {};
    },

    async recover(order) {
      if (order.phase !== "Onboarding" || inProgress(order.targetRepo)) return;
      await startOnboardingRunWhenAllowed(order);
    },

    snapshot() {
      return { runs: [...runs], pullRequests: [...pullRequests] };
    },

    restore(state) {
      for (const runId of state.runs) runs.add(runId);
      for (const [orderId, pullRequest] of state.pullRequests) pullRequests.set(orderId, pullRequest);
    },

    async abandoned(order) {
      held.delete(order.id);
      const pullRequest = pullRequests.get(order.id);
      if (pullRequest) {
        pullRequests.delete(order.id);
        try {
          await ports.repoHost.closePullRequest(order.targetRepo, pullRequest.number, "Its Order was abandoned.");
        } catch (error) {
          console.error(`Foreman could not close the Onboarding PR #${pullRequest.number}`, error);
        }
      }
      if (inProgress(order.targetRepo)) return;
      const next = context
        .orders()
        .find((candidate) => candidate.targetRepo === order.targetRepo && candidate.phase === "Onboarding");
      if (next) await startOnboardingRunWhenAllowed(next);
    },
  };
}

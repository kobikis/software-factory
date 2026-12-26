import { NO_CLAUDE_CREDENTIAL } from "@software-factory/agent-runner-sandcastle";
import { runBranch, type AgentRunner, type RunEvent, type RunRequest } from "@software-factory/foreman";
import { tryGit } from "../git.ts";
import type { Ending, Side, SideOutcome } from "./side.ts";

export interface BaselineOptions {
  readonly runner: Pick<AgentRunner, "startRun">;
  /** The Implementer's model. */
  readonly model: string;
}

type Ended = Extract<RunEvent, { type: "RunFinished" | "RunFailed" }>;

/** The Baseline: one plain Claude Code session, given the task's request and nothing else. */
export function baseline({ runner, model }: BaselineOptions): Side {
  return {
    name: "baseline",
    models: { session: model },
    async run({ task, copy, image, capUsd, spent }): Promise<SideOutcome> {
      const request: RunRequest = {
        role: "baseline",
        prompt: task.request,
        orderId: `benchmark-${task.id}`,
        targetRepo: copy.targetRepo,
        baseBranch: "main",
        image,
        model,
        budgetUsd: capUsd,
        plainSession: true,
      };
      let costUsd: number | undefined;
      let modelsUsed: readonly string[] = [];
      const { runId, ended } = await new Promise<{ runId: string; ended: Ended }>((resolve, reject) => {
        const started = runner.startRun(request, async (event) => {
          if (event.type === "RunCostUpdated") {
            costUsd = event.cost.estimatedUsd;
            spent(costUsd);
            modelsUsed = event.models ?? modelsUsed;
          } else if (event.type === "RunFinished" || event.type === "RunFailed") {
            resolve({ runId: event.runId, ended: event });
          } else if (event.type !== "RunProgressed") reject(new Error(`A plain session can't report ${event.type}.`));
        });
        started.catch(reject);
      });
      const costUnknown = ended.type === "RunFailed" && ended.costUnknown === true;
      const branch = runBranch(request, runId);
      const left = (await tryGit(copy.clone, ["rev-parse", "--quiet", "--verify", `refs/heads/${branch}^{commit}`])).code === 0;
      return {
        ending: endingOf(ended, costUsd !== undefined || costUnknown),
        ...(left && { branch }),
        costUsd: costUsd ?? 0,
        // Without a Cost it is free only when Claude Code never got to work.
        costKnown: costUsd !== undefined || (ended.type === "RunFailed" && !costUnknown && ended.budgetReached !== true),
        modelsUsed,
      };
    },
  };
}

/** `started`: Claude Code was at work, so what went wrong may be the session's own doing. */
function endingOf(ended: Ended, started: boolean): Ending {
  if (ended.type === "RunFinished") return { kind: "finished" };
  const { reason } = ended;
  if (ended.account !== undefined || ended.planLimit !== undefined || reason === NO_CLAUDE_CREDENTIAL) return { kind: "refused by Claude", reason };
  if (ended.budgetReached === true) return { kind: "stopped at its cap" };
  // `retry: false`: it was no plain session, its work was lost, or the sandbox refused the copy.
  if (!started || ended.sandbox === true || ended.gatewayDown === true || ended.retry === false) return { kind: "not run", reason };
  return { kind: "ended early", reason };
}

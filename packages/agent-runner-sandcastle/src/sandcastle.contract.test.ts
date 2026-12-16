import { describe, expect, it, vi } from "vitest";
import { createForeman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DockerSandboxImages,
  localClones,
  SandcastleAgentRunner,
  sandboxImageOverrideFromEnv,
  sandboxLimitsFromEnv,
  sandcastleConfigFromEnv,
  sandcastleSandbox,
} from "./index.ts";
import type { Sandbox, SandboxInvocation, SandboxResult } from "./sandbox.ts";

/**
 * Opt-in: one real grilling round trip, Claude Code in a Sandcastle Docker
 * sandbox, through the Foreman. It spends real tokens on your Claude plan
 * (an Opus PM, two short turns), clones the repo under FACTORY_REPOS_DIR and
 * leaves a `factory/order-…/pm-…` branch in that clone. Point it only at a
 * throwaway repo:
 *
 *   gh repo create <you>/sf-runner-test --private --add-readme
 *   npx sandcastle docker build-image   # in a clone of it; the image needs Matt Pocock's skills plugin
 *   ANTHROPIC_API_KEY=… SF_SANDCASTLE_CONTRACT_REPO=<you>/sf-runner-test \
 *     npx vitest run packages/agent-runner-sandcastle/src/sandcastle.contract.test.ts
 *
 * Runs start in the factory's Base image, which it builds first if no image has its hash (real Docker),
 * or in FACTORY_SANDBOX_IMAGE when that is set.
 * The sandbox is hardened as every real Run's is (README "Sandbox hardening"), so a pass also proves a
 * Run still works with no capabilities, no_new_privs, the limits (FACTORY_SANDBOX_*) and a non-root user.
 *
 * There is deliberately no default repo.
 */
const repo = process.env.SF_SANDCASTLE_CONTRACT_REPO;
const PROTECTED = new Set(["kobikis/software-factory"]);
const TURN_MS = 15 * 60_000;

if (!repo) {
  describe.skip("SandcastleAgentRunner with real Claude Code (set SF_SANDCASTLE_CONTRACT_REPO to a throwaway repo)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  if (PROTECTED.has(repo.toLowerCase())) {
    throw new Error(`Refusing to run the agent-runner contract test against ${repo}: use a throwaway repo`);
  }

  describe(`SandcastleAgentRunner against ${repo}`, () => {
    it(
      "grills with grill-with-docs, then resumes the same session with the owner's answer",
      async () => {
        const config = sandcastleConfigFromEnv(process.env);
        const turns: { invocation: SandboxInvocation; result?: SandboxResult; sessionIds: Set<string> }[] = [];
        const real = sandcastleSandbox({
          repoDir: localClones(config.reposDir),
          ...(config.agentEnv !== undefined && { agentEnv: config.agentEnv }),
          // The sandbox is hardened as every real Run's is (no capabilities, no_new_privs, these limits, non-root).
          limits: sandboxLimitsFromEnv(process.env),
        });
        // Records each turn and the session ids Claude Code reports in it.
        const recording: Sandbox = {
          async invoke(invocation) {
            const turn = { invocation, sessionIds: new Set<string>() } as (typeof turns)[number];
            turns.push(turn);
            const result = await real.invoke({
              ...invocation,
              onStreamEvent: (event) => {
                if (event.type === "raw") {
                  const id = /"session_id":"([^"]+)"/.exec(event.line)?.[1];
                  if (id) turn.sessionIds.add(id);
                }
                invocation.onStreamEvent(event);
              },
            });
            turn.result = result;
            return result;
          },
        };
        const ports = createFakePorts();
        const override = sandboxImageOverrideFromEnv(process.env);
        const foreman = createForeman(
          {
            ...ports,
            agentRunner: new SandcastleAgentRunner({ sandbox: recording, models: config.models }),
            sandboxImages: new DockerSandboxImages({ dataDir: mkdtempSync(join(tmpdir(), "sf-runner-contract-")) }),
          },
          override === undefined ? {} : { sandboxImage: override },
        );
        const started = await foreman.execute({
          type: "StartOrder",
          request: "Add a /health endpoint that answers 200 OK. Keep grilling to one or two short questions.",
          targetRepo: repo,
        });
        if (!started.ok) throw new Error(started.error);
        const order = () => foreman.orders().find((candidate) => candidate.id === started.orderId)!;

        await vi.waitFor(
          () => {
            const run = order().runs[0];
            if (run?.status === "Failed") throw new Error(String(order().conversation.at(-1)?.text));
            expect(order().awaitingAnswer).toBe(true);
          },
          { timeout: TURN_MS, interval: 1000 },
        );
        expect(turns[0]!.invocation.prompt).toMatch(/^\/mattpocock-skills:grill-with-docs /);
        expect(order().conversation.at(-1)?.round?.questions.length).toBeGreaterThan(0);
        const firstCost = order().runs[0]!.cost;
        expect(firstCost?.estimatedUsd).toBeGreaterThan(0);
        expect(firstCost?.outputTokens).toBeGreaterThan(0);
        const [session] = turns[0]!.sessionIds;

        await foreman.execute({
          type: "Answer",
          orderId: started.orderId,
          text: "Take your recommended answers. That's all I can tell you; finish now.",
          from: "ui",
        });
        // The second turn ends in another round (WaitingOnOwner) or the end of grilling (Finished).
        await vi.waitFor(() => expect(order().runs[0]!.status).not.toBe("Running"), { timeout: TURN_MS, interval: 1000 });

        expect(order().runs[0]!.status, String(order().conversation.at(-1)?.text)).not.toBe("Failed");
        expect(turns[1]!.invocation.resumeSession).toBe(session);
        expect([...turns[1]!.sessionIds]).toContain(session);
        expect(order().runs[0]!.cost!.estimatedUsd).toBeGreaterThan(firstCost!.estimatedUsd);

        await foreman.execute({ type: "AbandonOrder", orderId: started.orderId, from: "ui" });
      },
      2 * TURN_MS + 60_000,
    );
  });
}

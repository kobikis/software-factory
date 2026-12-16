import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { bootSteps, parseVerdict, verifierPrompt, type HoldoutScenario, type RunEvent } from "@software-factory/foreman";
import { describe, expect, it, vi } from "vitest";
import { DirectoryEvidenceStore, DockerSandboxImages, SandcastleAgentRunner, sandboxImageOverrideFromEnv, sandcastleConfigFromEnv, sandcastleSandbox } from "./index.ts";

/**
 * Opt-in: the real Verifier against a sample Target Repo
 * (fixtures/sample-target-repo, a tiny Node app with a home page, a JSON
 * greeting and a health check, and no About page). Claude Code in a
 * Sandcastle Docker sandbox boots it from its Run Recipe, waits for the health
 * check and exercises three Holdout Scenarios with throwaway scripts, keeping
 * evidence files. Two scenarios must pass, the About page one must fail.
 *
 * It needs Docker, the factory's sandbox image (with Playwright) and a Claude
 * credential (ANTHROPIC_API_KEY), and it spends real tokens (one Opus Verifier turn). The
 * sample repo is copied into a temp git repo, so no GitHub repo is involved:
 *
 *   SF_VERIFIER_E2E=1 ANTHROPIC_API_KEY=… \
 *     npx vitest run packages/agent-runner-sandcastle/src/verifier.e2e.test.ts
 */
const FIXTURE = new URL("../fixtures/sample-target-repo/", import.meta.url);
const TURN_MS = 20 * 60_000;
const ORDER_ID = "5a3b1e2f-0000-4000-8000-000000000022";
const INTEGRATION_BRANCH = `factory/order-${ORDER_ID.slice(0, 8)}/integration`;

const SCENARIOS: readonly HoldoutScenario[] = [
  { id: "H1", text: "Someone who opens the home page in a browser sees the heading \"Hello, factory\"." },
  { id: "H2", text: "A client that asks the greeting API gets JSON whose greeting is \"hello\"." },
  { id: "H3", text: "The home page has a link to an About page, and following it shows the About page." },
];

describe("the sample Target Repo", () => {
  it("has a Run Recipe the Verifier can boot it from", async () => {
    const recipe = await readFile(new URL("docs/agents/run-recipe.md", FIXTURE), "utf8");

    expect(bootSteps(recipe)).toEqual({
      boot: expect.stringContaining("npm start"),
      healthCheck: expect.stringContaining("/health"),
      seed: "None.",
    });
  });
});

if (process.env.SF_VERIFIER_E2E !== "1") {
  describe.skip("the real Verifier on a sample Target Repo (set SF_VERIFIER_E2E=1)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  describe("the real Verifier on a sample Target Repo", () => {
    it(
      "boots the app from its Run Recipe, waits for the health check and judges each scenario with evidence files",
      async () => {
        const temp = await mkdtemp(join(tmpdir(), "sf-verifier-e2e-"));
        try {
          const repoDir = join(temp, "sample-target-repo");
          await cp(FIXTURE, repoDir, { recursive: true });
          const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: repoDir });
          await git("init", "-q", "-b", "main");
          await git("add", ".");
          await git("-c", "user.name=Factory", "-c", "user.email=factory@example.invalid", "commit", "-qm", "Sample app");
          await git("branch", INTEGRATION_BRANCH);

          const config = sandcastleConfigFromEnv(process.env);
          const evidence = new DirectoryEvidenceStore({ root: join(temp, "evidence") });
          const runner = new SandcastleAgentRunner({
            models: config.models,
            evidenceFolder: (runId) => evidence.folderFor(runId),
            sandbox: sandcastleSandbox({
              repoDir: async () => repoDir,
              ...(config.agentEnv !== undefined && { agentEnv: config.agentEnv }),
            }),
          });
          // The factory's Base image, built first if no image has its hash; or FACTORY_SANDBOX_IMAGE.
          let image = sandboxImageOverrideFromEnv(process.env);
          if (image === undefined) {
            const built = await new DockerSandboxImages({ dataDir: join(temp, "data") }).ensureBase();
            if (!built.ok) throw new Error(`${built.error}\n${built.logTail}`);
            image = built.image;
          }
          const recipe = bootSteps(await readFile(join(repoDir, "docs/agents/run-recipe.md"), "utf8"))!;
          const order = { request: "A sample app", targetRepo: "sample/sample-target-repo", integrationBranch: INTEGRATION_BRANCH };
          const events: RunEvent[] = [];

          const { runId } = await runner.startRun(
            {
              role: "verifier",
              orderId: ORDER_ID,
              targetRepo: order.targetRepo,
              image,
              baseBranch: INTEGRATION_BRANCH,
              prompt: verifierPrompt(order, SCENARIOS, 1, recipe),
              collectsEvidence: true,
            },
            async (event) => {
              events.push(event);
            },
          );
          const end = await vi.waitFor(
            () => {
              const found = events.find((event) => event.type === "RunFinished" || event.type === "RunFailed");
              if (!found) throw new Error("The Verifier is still working");
              return found;
            },
            { timeout: TURN_MS, interval: 2000 },
          );

          expect(end.type, JSON.stringify(end)).toBe("RunFinished");
          const verdict = parseVerdict(end.type === "RunFinished" ? (end.summary ?? "") : "", SCENARIOS);
          if ("error" in verdict) throw new Error(verdict.error);
          expect(verdict.boot?.passed, verdict.boot?.evidence).toBe(true);
          expect(verdict.verdicts.map(({ scenarioId, passed }) => ({ scenarioId, passed }))).toEqual([
            { scenarioId: "H1", passed: true },
            { scenarioId: "H2", passed: true },
            { scenarioId: "H3", passed: false },
          ]);
          const files = await evidence.list(runId);
          for (const id of ["H1", "H2", "H3"]) {
            expect(files.some((file) => file.path.startsWith(`${id}/`)), `evidence for ${id}`).toBe(true);
          }
          expect(files.some((file) => file.path.startsWith("boot/")), "boot evidence").toBe(true);
          // The Verifier judges; it never commits.
          expect(end.type === "RunFinished" ? end.commits : []).toEqual([]);
        } finally {
          await rm(temp, { recursive: true, force: true });
        }
      },
      TURN_MS + 60_000,
    );
  });
}

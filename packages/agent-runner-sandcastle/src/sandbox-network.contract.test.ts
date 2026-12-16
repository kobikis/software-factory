import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sandboxNetworkFromEnv, sandcastleSandbox } from "./index.ts";
import type { AgentStreamEvent } from "./sandbox.ts";

/**
 * Opt-in: a real locked sandbox, on real Docker, reaches Anthropic and GitHub
 * through the sandbox gateway, and nothing else (ADR-0012). It makes the
 * `sf-sandbox` networks and the `sf-sandbox-gateway` relay container, starts
 * the gateway in this process, and runs commands and one short Claude Code
 * turn (the cheapest model: a fraction of a cent on your plan) in a temp git
 * repo. Never run by default, nor by implementers:
 *
 *   SF_SANDBOX_NETWORK_CONTRACT=1 FACTORY_SANDBOX_IMAGE=software-factory-sandbox:<hash> ANTHROPIC_API_KEY=… \
 *     npx vitest run packages/agent-runner-sandcastle/src/sandbox-network.contract.test.ts
 *
 * GH_TOKEN is optional: without it, GitHub is reached anonymously. The
 * image is the factory's Base image, which it builds itself (ADR-0018): its
 * tag is in the start-up log, or build it with SF_SANDBOX_IMAGE_CONTRACT.
 */
const enabled = process.env.SF_SANDBOX_NETWORK_CONTRACT === "1";
const TURN_MS = 5 * 60_000;

if (!enabled) {
  describe.skip("the locked sandbox network on real Docker (set SF_SANDBOX_NETWORK_CONTRACT=1)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  describe("the locked sandbox network on real Docker", () => {
    const image = process.env.FACTORY_SANDBOX_IMAGE;
    if (!image) throw new Error("Set FACTORY_SANDBOX_IMAGE to the factory's Base image (software-factory-sandbox:<hash>, which the factory builds at start)");
    const clone = mkdtempSync(join(tmpdir(), "sf-network-contract-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: clone, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    writeFileSync(join(clone, "README.md"), "# Network contract\n");
    git("add", "README.md");
    git("-c", "user.name=Factory", "-c", "user.email=factory@example.com", "commit", "-q", "-m", "Start");
    const { network } = sandboxNetworkFromEnv(process.env);
    if (network === undefined) throw new Error("Unset FACTORY_SANDBOX_EGRESS: this test checks the locked network");
    const sandbox = sandcastleSandbox({ repoDir: async () => clone, network });
    let commands = 0;
    /** Runs `command` in a locked sandbox on a throwaway branch: its exit status and output. */
    const inSandbox = (command: string) =>
      sandbox.runCommand!({ targetRepo: "local/network-contract", image, branch: `network-contract-${++commands}`, baseBranch: "main", command, timeoutSeconds: 60 });

    it("reaches GitHub through the gateway (git, by insteadOf)", async () => {
      const ran = await inSandbox("git ls-remote https://github.com/octocat/Hello-World HEAD");
      expect(ran.exitCode, ran.output).toBe(0);
      expect(ran.output).toMatch(/[0-9a-f]{40}\s+HEAD/);
    }, TURN_MS);

    it("reaches an allowlisted registry through a tunnel", async () => {
      const ran = await inSandbox("curl -sS -o /dev/null -w '%{http_code}' https://pypi.org/simple/");
      expect(ran.exitCode, ran.output).toBe(0);
      expect(ran.output).toBe("200");
    }, TURN_MS);

    it("can't reach example.com, through the gateway or around it", async () => {
      const proxied = await inSandbox("curl -sS -m 20 https://example.com");
      const direct = await inSandbox("curl -sS -m 20 --noproxy '*' https://example.com");
      const anthropicDirect = await inSandbox("curl -sS -m 20 --noproxy '*' https://api.anthropic.com");
      expect([proxied.exitCode, direct.exitCode, anthropicDirect.exitCode].every((code) => code !== 0), JSON.stringify([proxied, direct, anthropicDirect])).toBe(true);
    }, TURN_MS);

    it("reaches Anthropic through the gateway: a Claude Code turn with only the placeholder works", async () => {
      const lines: string[] = [];
      await sandbox.invoke({
        targetRepo: "local/network-contract",
        image,
        branch: "network-contract-claude",
        baseBranch: "main",
        model: "claude-haiku-5-5",
        prompt: "Reply with the single word OK, then <promise>COMPLETE</promise>.",
        appendSystemPrompt: "Answer in one line.",
        maxBudgetUsd: 0.05,
        signal: new AbortController().signal,
        onStreamEvent: (event: AgentStreamEvent) => {
          if (event.type === "raw") lines.push(event.line);
        },
      });
      const result = lines.map((line) => JSON.parse(line) as { type?: string; is_error?: boolean; result?: string }).find((line) => line.type === "result");
      expect(result?.is_error, result?.result).toBe(false);
      expect(result?.result).toContain("OK");
    }, TURN_MS);
  });
}

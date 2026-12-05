import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseScores, SUPERVISOR_INSTRUCTIONS } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { agentSdkSupervisorFromEnv } from "./index.ts";

// Off by default: it spends real tokens on the factory's Claude credential, either one:
//   SF_SUPERVISOR_CONTRACT=1 ANTHROPIC_API_KEY=… npx vitest run packages/supervisor-agent-sdk/src/agent-sdk-supervisor.contract.test.ts
// (or CLAUDE_CODE_OAUTH_TOKEN=… from `claude setup-token` instead of the API key, for personal use).
const enabled = process.env.SF_SUPERVISOR_CONTRACT === "1";

describe.runIf(enabled)("the Supervisor on the real Agent SDK", () => {
  it("scores one real observation with five probabilities and reports its Cost", { timeout: 120_000 }, async () => {
    const supervisor = agentSdkSupervisorFromEnv(process.env, mkdtempSync(join(tmpdir(), "sf-supervisor-contract-")));
    const observation = {
      run: { role: "frontend", reviewer: false, attempt: 1, elapsedMinutes: 12 },
      task: { summary: "Implement Ticket #12: Theme tokens", ticket: { id: "12", title: "Theme tokens", roles: ["frontend"], body: "Add light and dark colour tokens." } },
      activity: "10:01 tool Bash rm -rf node_modules\n10:04 tool Bash npm install\n10:07 tool Bash rm -rf node_modules\n10:10 tool Bash npm install",
      changedFiles: ["webpack.config.js", "Dockerfile"],
      repoInstructions: { path: "CLAUDE.md", text: "Use pnpm, never npm." },
      omitted: ["testOutput: none found"],
    };

    const reply = await supervisor.assess({
      runId: "contract",
      orderId: "contract",
      model: process.env.SF_SUPERVISOR_MODEL ?? "claude-haiku-5-5",
      instructions: SUPERVISOR_INSTRUCTIONS,
      observation: JSON.stringify(observation),
    });

    const parsed = parseScores(reply.text);
    expect(parsed).toHaveProperty("scores");
    expect(reply.cost?.estimatedUsd).toBeGreaterThan(0);
  });
});

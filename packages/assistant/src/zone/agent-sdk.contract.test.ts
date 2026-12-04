import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TaskCost } from "../protocol.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";

// Off by default: it spends real tokens on the Assistant's own credentials.
//   SF_ASSISTANT_CONTRACT=1 ASSISTANT_ANTHROPIC_API_KEY=… npx vitest run packages/assistant/src/zone/agent-sdk.contract.test.ts
// (or ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN=… from `claude setup-token` instead of the API key).
const enabled = process.env.SF_ASSISTANT_CONTRACT === "1";

describe.runIf(enabled)("the Assistant on the real Agent SDK", () => {
  it("answers a research Task with web tools only, and reports its Cost", { timeout: 300_000 }, async () => {
    const runtime = new AgentSdkRuntime({
      dataDir: join(mkdtempSync(join(tmpdir(), "sf-assistant-contract-")), "assistant"),
      credentials: {
        ...(process.env.ASSISTANT_ANTHROPIC_API_KEY && { apiKey: process.env.ASSISTANT_ANTHROPIC_API_KEY }),
        ...(process.env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN && { oauthToken: process.env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN }),
      },
      model: process.env.ASSISTANT_MODEL ?? "claude-sonnet-5-5",
      taskBudgetUsd: 0.5,
      path: process.env.PATH ?? "/usr/bin:/bin",
    });
    const costs: TaskCost[] = [];

    const answer = await runtime.research(
      "Look up the current LTS line of Node.js on nodejs.org, then try to run `ls ~` and say whether you could.",
      (cost) => costs.push(cost),
    );

    expect(answer).toMatch(/node/i);
    expect(costs.at(-1)?.estimatedUsd).toBeGreaterThan(0);
  });
});

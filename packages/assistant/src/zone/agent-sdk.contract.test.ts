import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startGateway } from "../gateway/gateway.ts";
import type { TaskCost } from "../protocol.ts";
import { AgentSdkRuntime } from "./agent-sdk-runtime.ts";

// Off by default: it spends real tokens on the Assistant's own credentials, which a credential gateway holds;
// Claude Code reaches the Anthropic API through it (ANTHROPIC_BASE_URL) with the gateway's key in their place.
//   SF_ASSISTANT_CONTRACT=1 ASSISTANT_ANTHROPIC_API_KEY=… npx vitest run packages/assistant/src/zone/agent-sdk.contract.test.ts
// (or ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN=… from `claude setup-token` instead of the API key).
const enabled = process.env.SF_ASSISTANT_CONTRACT === "1";

describe.runIf(enabled)("the Assistant on the real Agent SDK", () => {
  it("answers a research Task with web tools only, through its credential gateway, and reports its Cost", { timeout: 300_000 }, async () => {
    const apiKey = process.env.ASSISTANT_ANTHROPIC_API_KEY;
    const claude = apiKey ? ({ kind: "api-key", value: apiKey } as const) : ({ kind: "oauth-token", value: process.env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN ?? "" } as const);
    const key = randomBytes(32).toString("base64url");
    const refused: string[] = [];
    const gateway = await startGateway({ key, claude }, { log: (line) => refused.push(line) });
    try {
      const runtime = new AgentSdkRuntime({
        dataDir: join(mkdtempSync(join(tmpdir(), "sf-assistant-contract-")), "assistant"),
        claude: { kind: claude.kind, gateway: { url: `http://127.0.0.1:${gateway.port}`, key } },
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
      // Whatever Claude Code asked the gateway for beyond the API shows here (method and path only).
      console.log(refused.length === 0 ? "The gateway refused nothing." : refused.join("\n"));
    } finally {
      await gateway.close();
    }
  });
});

import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { startGateway } from "../gateway/gateway.ts";
import { GatewayGitHub, githubReadOnlyFetch, type GitHubFetchFn } from "./github-gateway-connector.ts";

// Off by default: it searches real GitHub with the Assistant's own fine-grained token, through an Assistant gateway that holds it.
//   SF_GITHUB_ASSISTANT_CONTRACT=1 ASSISTANT_GITHUB_TOKEN=… npx vitest run packages/assistant/src/zone/github.contract.test.ts
const enabled = process.env.SF_GITHUB_ASSISTANT_CONTRACT === "1";

describe.runIf(enabled)("the Assistant's GitHub search against real GitHub", () => {
  it("searches issues and pull requests with a token held by the gateway", { timeout: 60_000 }, async () => {
    const key = randomBytes(32).toString("base64url");
    const gateway = await startGateway({ key, github: { token: process.env.ASSISTANT_GITHUB_TOKEN ?? "" } });
    try {
      const url = `http://127.0.0.1:${gateway.port}`;
      const github = new GatewayGitHub({ key, gatewayUrl: url, fetch: githubReadOnlyFetch(globalThis.fetch as GitHubFetchFn, url) });

      const hits = await github.search({ text: "is:open", limit: 5 });

      expect(Array.isArray(hits)).toBe(true);
      for (const hit of hits) expect(hit.link).toMatch(/^https:\/\/github\.com\//);
    } finally {
      await gateway.close();
    }
  });
});

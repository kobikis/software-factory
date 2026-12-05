import { describe, expect, it } from "vitest";
import { checkGitHubToken, githubApi } from "./github-token-check";

// Off by default: it checks real tokens with real GitHub, as the card does, to confirm GitHub answers the
// permission probes as the fake does (403 without a permission; 422 for a write body with it).
//   SF_GITHUB_ASSISTANT_CONTRACT=1 ASSISTANT_GITHUB_TOKEN=<a token made with the card's permissions> \
//     [GITHUB_CONTRACT_ADMIN_TOKEN=<one that can also administer its repos>] \
//     npx vitest run apps/web/src/server/github-token-check.contract.test.ts
const enabled = process.env.SF_GITHUB_ASSISTANT_CONTRACT === "1";

describe.runIf(enabled)("checking a GitHub token against real GitHub", () => {
  it("takes a token made with exactly the card's permissions", { timeout: 60_000 }, async () => {
    const checked = await checkGitHubToken(githubApi(), process.env.ASSISTANT_GITHUB_TOKEN ?? "");

    expect(checked).toMatchObject({ ok: true, grant: { permissions: ["metadata", "issues", "pulls", "contents", "actions"] } });
  });

  it.runIf(process.env.GITHUB_CONTRACT_ADMIN_TOKEN !== undefined)("refuses one that can administer its repos", { timeout: 60_000 }, async () => {
    const checked = await checkGitHubToken(githubApi(), process.env.GITHUB_CONTRACT_ADMIN_TOKEN ?? "");

    expect(checked).toEqual({ ok: false, refusal: { problem: "beyond", beyond: ["administration:write"] } });
  });
});

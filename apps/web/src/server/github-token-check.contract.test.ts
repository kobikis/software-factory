import { describe, expect, it } from "vitest";
import { checkGitHubToken, githubApi } from "./github-token-check";

// Off by default: it checks a real token with real GitHub, as the card does, to confirm GitHub answers the
// card's reads as the fake does (200 with a permission, 403 without; a private repo checked when the token reaches one).
//   SF_GITHUB_ASSISTANT_CONTRACT=1 ASSISTANT_GITHUB_TOKEN=<a token made with the card's permissions> \
//     npx vitest run apps/web/src/server/github-token-check.contract.test.ts
const enabled = process.env.SF_GITHUB_ASSISTANT_CONTRACT === "1";

describe.runIf(enabled)("checking a GitHub token against real GitHub", () => {
  it("takes a token made with exactly the card's permissions, by reading alone", { timeout: 60_000 }, async () => {
    const checked = await checkGitHubToken(githubApi(), process.env.ASSISTANT_GITHUB_TOKEN ?? "");

    expect(checked).toMatchObject({ ok: true, grant: { permissions: ["metadata", "issues", "pulls", "contents", "actions", "statuses"] } });
    if (checked.ok) console.log(`checked on ${checked.grant.checkedOn}${checked.grant.checkedOnPublic ? " (public)" : ""}${checked.grant.emptyRepo ? " (empty)" : ""}`);
  });
});

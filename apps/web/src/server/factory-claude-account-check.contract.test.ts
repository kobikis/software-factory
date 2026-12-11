import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { factoryClaudeAccountCheck } from "./factory-claude-account-check";

// Off by default: it checks real credentials with real Claude, as Resume on a
// Claude account item does (one request to the cheapest model, one token back,
// a fraction of a cent each), to confirm Claude answers as the fake Anthropic
// does. Give either credential, or both; a test without its credential is skipped.
//   SF_CLAUDE_ACCOUNT_CONTRACT=1 SF_CONTRACT_ANTHROPIC_API_KEY=<a working API key> \
//     SF_CONTRACT_CLAUDE_CODE_OAUTH_TOKEN=<a working `claude setup-token` token> \
//     npx vitest run apps/web/src/server/factory-claude-account-check.contract.test.ts
// Nothing here prints a credential: a failure shows only the check's words, which never repeat it.
const enabled = process.env.SF_CLAUDE_ACCOUNT_CONTRACT === "1";
const apiKey = process.env.SF_CONTRACT_ANTHROPIC_API_KEY?.trim() ?? "";
const token = process.env.SF_CONTRACT_CLAUDE_CODE_OAUTH_TOKEN?.trim() ?? "";

const check = (env: Readonly<Record<string, string>>) => factoryClaudeAccountCheck({ connectionEnv: () => env }).check();

describe.runIf(enabled)("the factory's Claude account check against real Claude", () => {
  it.runIf(apiKey !== "")("takes a working API key", { timeout: 60_000 }, async () => {
    expect(await check({ ANTHROPIC_API_KEY: apiKey })).toEqual({ ok: true });
  });

  it.runIf(token !== "")("takes a working subscription token", { timeout: 60_000 }, async () => {
    expect(await check({ CLAUDE_CODE_OAUTH_TOKEN: token })).toEqual({ ok: true });
  });

  it("answers credential for a made-up API key and a made-up token", { timeout: 60_000 }, async () => {
    const madeUp = randomBytes(24).toString("hex");

    expect(await check({ ANTHROPIC_API_KEY: `sk-ant-api03-${madeUp}` })).toMatchObject({ ok: false, refusal: "credential" });
    expect(await check({ CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-${madeUp}` })).toMatchObject({ ok: false, refusal: "credential" });
  });
});

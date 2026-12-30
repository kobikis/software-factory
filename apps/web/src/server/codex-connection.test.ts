import { createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryConnectionSecrets, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCodexConnection } from "./codex-connection";
import type { Env } from "./connection-changes";
import { effectiveEnv, OPENAI_KEY_VARIABLE, resolveConnections } from "./connections";
import { checkOpenAiKey, fakeOpenAiFetch } from "./openai-key-check";

// Codex's server side (ADR-0024): its card's key, against a fake OpenAI, with
// secrets in memory. What it shares with Claude for the factory is tested there.

/** Built at run time, never printed: no key-shaped text sits in the source. */
const plantedKey = (marker = "") => ["sk-", "proj-", `PLANTED${marker}`, randomBytes(12).toString("hex")].join("");

async function setUp(env: Env = {}) {
  const foreman = createForeman(createFakePorts({ now: new Date("2026-12-05T10:00:00Z") }), { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const secrets = new InMemoryConnectionSecrets();
  let connectionEnv: Env = effectiveEnv(env, await resolveConnections(env, secrets));
  const connection = createCodexConnection({
    foreman,
    secrets,
    env: () => env,
    setConnectionEnv: (next) => void (connectionEnv = next),
    checkKey: (key) => checkOpenAiKey(key, { fetch: fakeOpenAiFetch }),
    checks: new InMemoryStateStore(),
    now: () => new Date("2026-12-05T10:00:00Z"),
  });
  const card = () => foreman.connections().find((view): view is Extract<ConnectionView, { name: "codex" }> => view.name === "codex")!;
  return { connection, secrets, card, events, keyNow: () => connectionEnv[OPENAI_KEY_VARIABLE] };
}

describe("the Codex card", () => {
  it("keeps a key OpenAI took, for the gateway to add from then on, and deletes it on Disconnect", async () => {
    const { connection, secrets, card, keyNow, events } = await setUp();
    const key = plantedKey();
    await connection.report("start");
    expect(card()).toMatchObject({ state: "not-connected", details: {} });

    expect(await connection.connect({ apiKey: ` ${key} ` })).toMatchObject({ ok: true });

    expect(await secrets.read("factory-openai-api-key")).toBe(key);
    expect(keyNow()).toBe(key);
    expect(card()).toMatchObject({ state: "connected", details: { keyCheckedAt: "2026-12-05T10:00:00.000Z", keyWorks: true } });
    expect(await connection.disconnect()).toMatchObject({ ok: true });
    expect(await secrets.read("factory-openai-api-key")).toBeUndefined();
    expect(keyNow()).toBeUndefined();
    expect(card().state).toBe("not-connected");
    expect(JSON.stringify(events)).not.toContain(key);
  });

  it("keeps no key OpenAI refused, or that isn't OpenAI's, and never repeats it", async () => {
    const { connection, secrets } = await setUp();
    const refused = plantedKey("refused");

    const answers = [await connection.connect({ apiKey: refused }), await connection.connect({ apiKey: ["sk-ant-", "api03-PLANTED"].join("") }), await connection.connect({ apiKey: "PLANTED" })];

    expect(answers).toEqual([
      { ok: false, status: 422, keyProblem: expect.stringContaining("OpenAI refused the API key") },
      { ok: false, status: 422, keyProblem: expect.stringContaining("Anthropic key") },
      { ok: false, status: 422, keyProblem: expect.stringContaining("isn't an OpenAI API key") },
    ]);
    expect(JSON.stringify(answers)).not.toContain("PLANTED");
    expect(await secrets.read("factory-openai-api-key")).toBeUndefined();
  });

  it("is read-only while the env file sets its key, and takes no notice of an OPENAI_API_KEY meant for something else", async () => {
    const set = await setUp({ FACTORY_OPENAI_API_KEY: plantedKey() });
    await set.connection.report("start");
    expect(set.card()).toMatchObject({ state: "from-env", envVariables: ["FACTORY_OPENAI_API_KEY"] });
    expect(await set.connection.disconnect()).toMatchObject({ ok: false, status: 409 });

    const other = await setUp({ OPENAI_API_KEY: plantedKey() });
    await other.connection.report("start");
    expect(other.card().state).toBe("not-connected");
    expect(other.keyNow()).toBeUndefined();
  });
});

describe("checking an OpenAI API key", () => {
  const answering = (status: number) => {
    const asked: { url: string; authorization: string | null }[] = [];
    const fetch = async (url: string, init: RequestInit) => (asked.push({ url, authorization: new Headers(init.headers).get("authorization") }), new Response("{}", { status }));
    return { asked, fetch };
  };

  it("lists its models, which spends nothing", async () => {
    const { asked, fetch } = answering(200);
    const key = plantedKey();

    expect(await checkOpenAiKey(key, { fetch })).toEqual({ ok: true, message: "OpenAI took the API key." });
    expect(asked).toEqual([{ url: "https://api.openai.com/v1/models", authorization: `Bearer ${key}` }]);
  });

  it.each([
    [401, false, /refused/],
    [403, true, /Responses API/],
    [429, true, /rate-limiting/],
    [500, false, /couldn't answer the check \(500\)/],
  ])("reads a %i", async (status, ok, message) => {
    expect(await checkOpenAiKey(plantedKey(), answering(status))).toEqual({ ok, message: expect.stringMatching(message) });
  });

  it("says when OpenAI can't be reached", async () => {
    expect(await checkOpenAiKey(plantedKey(), { fetch: async () => Promise.reject(new TypeError("fetch failed")) })).toMatchObject({ ok: false, message: expect.stringMatching(/Couldn't reach OpenAI/) });
  });
});

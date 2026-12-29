/**
 * Checks an OpenAI API key, for the Codex card (ADR-0024): asks OpenAI for its
 * list of models, which costs nothing. It can't tell whether the account has credit.
 */

/** What a check found, in words for the owner. Never holds the key. */
export interface OpenAiKeyCheckResult {
  readonly ok: boolean;
  readonly message: string;
}

export type OpenAiKeyCheck = (key: string) => Promise<OpenAiKeyCheckResult>;

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Why `value` can't be an OpenAI API key, if it can't. The words never repeat it. */
export function openAiKeyProblem(value: string): string | undefined {
  if (value.startsWith("sk-ant-")) return "That's an Anthropic key. This card takes an OpenAI API key.";
  return /^sk-[\w-]+$/.test(value) ? undefined : "That isn't an OpenAI API key (they start sk-). Make one on OpenAI's platform.";
}

export async function checkOpenAiKey(key: string, { fetch = globalThis.fetch }: { readonly fetch?: Fetch } = {}): Promise<OpenAiKeyCheckResult> {
  const problem = openAiKeyProblem(key);
  if (problem !== undefined) return { ok: false, message: problem };
  let status: number;
  try {
    ({ status } = await fetch("https://api.openai.com/v1/models", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000), redirect: "error" }));
  } catch {
    return { ok: false, message: "Couldn't reach OpenAI. Try again in a minute." };
  }
  if (status === 200) return { ok: true, message: "OpenAI took the API key." };
  // A restricted key may be barred from listing models and still be allowed the Responses API.
  if (status === 403) return { ok: true, message: "OpenAI knows the API key, but won't let it list models. Make sure it may write to the Responses API." };
  if (status === 429) return { ok: true, message: "OpenAI took the API key, but is rate-limiting it right now." };
  if (status === 401) return { ok: false, message: "OpenAI refused the API key: it's wrong or revoked. Make a new one on OpenAI's platform." };
  return { ok: false, message: `OpenAI couldn't answer the check (${status}). Try again in a minute.` };
}

/** A stand-in for OpenAI, for FACTORY_FAKE_OPENAI_CHECK=1 (the end-to-end tests): refuses a key with "refused" in it, takes any other, and reaches nothing. */
export async function fakeOpenAiFetch(_input: string, init: RequestInit): Promise<Response> {
  const refused = new Headers(init.headers).get("authorization")?.includes("refused") === true;
  return new Response("{}", { status: refused ? 401 : 200 });
}

/** The real check, or with FACTORY_FAKE_OPENAI_CHECK=1 the same check against the fake OpenAI. */
export function openAiKeyCheckFromEnv(env: Readonly<Record<string, string | undefined>>): OpenAiKeyCheck {
  return (key) => checkOpenAiKey(key, env.FACTORY_FAKE_OPENAI_CHECK === "1" ? { fetch: fakeOpenAiFetch } : {});
}

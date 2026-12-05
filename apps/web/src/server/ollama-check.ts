import { isCloudModel, ollamaBase, ollamaModelProblem } from "@software-factory/foreman";

/**
 * What a check of the local model found: the models Ollama has on this
 * machine, and for a picked one, whether it answered a tiny prompt and can
 * use tools. In words for the owner, never a secret (there is none).
 */
export type OllamaCheckResult =
  | { readonly ok: true; readonly models: readonly string[]; readonly message: string; readonly answered?: boolean; readonly tools?: boolean }
  | { readonly ok: false; readonly status: 400 | 502; readonly error: string };

/** Checks Ollama at `address` (already on this machine's loopback), trying `model` if given. */
export type OllamaCheck = (address: string, model?: string) => Promise<OllamaCheckResult>;

type FetchFn = (url: string, init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect: "manual" }) => Promise<Response>;

/** How long Ollama has to list its models, and to answer the tiny prompt (a model may have to load first). */
const LIST_TIMEOUT_MS = 5_000;
const PROMPT_TIMEOUT_MS = 90_000;

/** The tiny prompt a check runs, locally and free. */
export const LOCAL_CHECK_PROMPT = "Reply with the word OK.";

const TOOLS_WORK = "It can use tools: Gmail, Calendar, Drive and memory lookups, and public web pages until a Task reads something private. No web search.";
const NO_TOOLS = "It can't use tools, so it answers from the request alone: no Gmail, Calendar, Drive, memory or web pages.";

function modelsWords(models: readonly string[]): string {
  return models.length === 1 ? `Ollama has 1 model on this machine: ${models[0]}.` : `Ollama has ${models.length} models on this machine: ${models.join(", ")}.`;
}

/**
 * The real check, against Ollama itself: its model list (leaving out cloud
 * models, which run on ollama.com), and for a picked model its details and
 * one tiny prompt. It talks only to `address`, which the caller has checked
 * is on this machine, and never follows a redirect.
 */
export function createOllamaCheck(fetchFn: FetchFn = fetch as FetchFn): OllamaCheck {
  return async (address, model) => {
    const base = ollamaBase(address);
    const unreachable = { ok: false as const, status: 502 as const, error: `Ollama isn't answering at ${base}. Start it (\`ollama serve\`), or check the address.` };
    const post = (path: string, body: object, timeoutMs: number) =>
      fetchFn(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
      });
    let models: string[];
    try {
      const response = await fetchFn(`${base}/api/tags`, { method: "GET", signal: AbortSignal.timeout(LIST_TIMEOUT_MS), redirect: "manual" });
      if (!response.ok) return unreachable;
      const listed = ((await response.json()) as { models?: unknown }).models;
      models = (Array.isArray(listed) ? listed : []).flatMap((entry: unknown) => {
        const { name, remote_host } = (entry ?? {}) as { name?: unknown; remote_host?: unknown };
        return typeof name === "string" && remote_host === undefined && !isCloudModel(name) && ollamaModelProblem(name) === undefined ? [name] : [];
      });
    } catch {
      return unreachable;
    }
    if (models.length === 0) {
      return { ok: true, models, message: "Ollama is running, but has no models that run on this machine. Pull one with `ollama pull llama3.2`, then check again." };
    }
    if (model === undefined) return { ok: true, models, message: `${modelsWords(models)} Pick one, then check again to try it.` };
    if (!models.includes(model)) return { ok: true, models, message: `${modelsWords(models)} It doesn't have ${model}: pull it with \`ollama pull ${model}\`, or pick another.` };
    try {
      const details = (await (await post("/api/show", { model }, LIST_TIMEOUT_MS)).json()) as { capabilities?: unknown };
      const tools = Array.isArray(details.capabilities) && details.capabilities.includes("tools");
      const answer = await post("/api/chat", { model, messages: [{ role: "user", content: LOCAL_CHECK_PROMPT }], stream: false, options: { num_predict: 8 } }, PROMPT_TIMEOUT_MS);
      if (!answer.ok) return { ok: true, models, answered: false, tools, message: `${modelsWords(models)} ${model} didn't answer a tiny prompt (Ollama said ${answer.status}).` };
      return { ok: true, models, answered: true, tools, message: `${modelsWords(models)} ${model} answered a tiny prompt, locally and free. ${tools ? TOOLS_WORK : NO_TOOLS}` };
    } catch {
      return { ok: true, models, answered: false, message: `${modelsWords(models)} ${model} didn't answer a tiny prompt in time.` };
    }
  };
}

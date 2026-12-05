/**
 * The Assistant's local model: a model on Ollama on this machine, so what
 * the Assistant reads (mail, documents) never goes to a model provider. Its
 * address must be plain http on this machine's loopback, and its model one
 * that runs here: Ollama's cloud models (a `cloud` tag, like
 * `gpt-oss:120b-cloud`) send the prompt to ollama.com, so they are refused.
 *
 * The Assistant keeps the same rules in packages/assistant/src/local-model.ts,
 * which can't import the factory (ADR-0004); a test there keeps the two in
 * step. Browser code reads these from `/client`.
 */

/** Where Ollama listens unless the owner says otherwise. */
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

/** A local Task has no Cost to stop at: it stops after this many model turns, or this long. */
export const LOCAL_TASK_LIMITS = { turns: 10, minutes: 5 } as const;

/** This machine's loopback, as a URL names it. */
export const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "localhost", "[::1]"];

/** `value` as a URL when it is plain http on this machine's loopback, with no user or password; else undefined. */
export function loopbackHttpUrl(value: unknown): URL | undefined {
  let url: URL | undefined;
  try {
    url = typeof value === "string" ? new URL(value.trim()) : undefined;
  } catch {
    url = undefined;
  }
  return url !== undefined && url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname) && !url.username && !url.password ? url : undefined;
}

/** Why `value` can't be Ollama's address, if it can't: plain http on this machine's loopback, nothing but a host and port. */
export function ollamaAddressProblem(value: unknown): string | undefined {
  const url = loopbackHttpUrl(value);
  if (url === undefined || url.pathname !== "/" || url.search || url.hash) {
    return "The local model's address must be on this machine: http on 127.0.0.1, localhost or [::1], like http://127.0.0.1:11434.";
  }
  return undefined;
}

/** Ollama's address as a base URL without a trailing slash; throws with the problem when it isn't on this machine. */
export function ollamaBase(value: string): string {
  const problem = ollamaAddressProblem(value);
  if (problem !== undefined) throw new Error(problem);
  return new URL(value.trim()).origin;
}

/** An Ollama cloud model, which runs on ollama.com: its tag is `cloud` or ends in `-cloud`. */
export function isCloudModel(name: string): boolean {
  return /(^|[:-])cloud$/i.test(name.trim());
}

/** Why `value` can't be the local model's name, if it can't. The words never repeat it. */
export function ollamaModelProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9][\w.\-/]{0,150}(:[\w.\-]{1,80})?$/.test(value)) {
    return "The local model is a model name as Ollama lists it, like llama3.2 or qwen3:8b.";
  }
  if (isCloudModel(value)) return "That's one of Ollama's cloud models, which sends what it reads to ollama.com. Pick a model that runs on this machine.";
  return undefined;
}

/** A local Task's limits in words: "up to 10 turns or 5 minutes a Task, free". */
export function localTaskLimitWords(): string {
  return `up to ${LOCAL_TASK_LIMITS.turns} turns or ${LOCAL_TASK_LIMITS.minutes} minutes a Task, free`;
}

import type { Cost, TokenPrices } from "@software-factory/foreman";

/**
 * What a Second-vendor Reviewer's turn may ask OpenAI's API for (ADR-0024),
 * and what it costs. OpenAI's servers can search, fetch, run code and call
 * MCP servers for a request, and keep it for later, so the gateway forwards
 * only what `codex exec` needs, and nothing that has them do any of that.
 */

/** Whether the request asks for the one thing `codex exec` needs: a model's answer. */
export function isCodexCall(method: string, path: string): boolean {
  return method === "POST" && path === "/v1/responses";
}

export const NOT_A_CODEX_CALL = "only Codex's model requests are forwarded";

/** Tools that run in the agent's own sandbox; a `namespace` only groups them. Every tool OpenAI runs itself has another type. */
const OWN_TOOLS = new Set(["function", "custom"]);

/** Fields that hold a schema or a grammar: words the model only reads. */
const ONLY_READ = new Set(["parameters", "output_schema", "format", "text", "client_metadata", "metadata"]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isOwnTool(tool: unknown): boolean {
  if (!isObject(tool)) return false;
  if (tool.type === "namespace") return Array.isArray(tool.tools) && tool.tools.every(isOwnTool);
  return typeof tool.type === "string" && OWN_TOOLS.has(tool.type);
}

/**
 * Why a Responses request isn't forwarded, or undefined. It must be for the
 * model whose prices the owner gave, streamed (the usage at the end of the
 * stream is what it costs), kept by nobody and whole in itself; every tool in
 * it, in `tools` or in an input item that adds some, must be the agent's own; and no
 * image or file is given by URL, which OpenAI would fetch.
 */
export function openAiRequestProblem(request: unknown, model: string): string | undefined {
  if (!isObject(request)) return "only JSON requests are forwarded";
  if (request.model !== model) return "only the model the owner picked is forwarded";
  if (request.stream !== true || (request.background !== undefined && request.background !== false)) return "only streamed requests are forwarded";
  if (request.store !== false) return "requests OpenAI would store are refused";
  if (["conversation", "previous_response_id", "prompt"].some((field) => request[field] !== undefined && request[field] !== null)) return "requests that build on something stored are refused";
  return problemIn(request);
}

function problemIn(part: unknown): string | undefined {
  if (Array.isArray(part)) {
    for (const item of part) {
      const problem = problemIn(item);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  if (!isObject(part)) return undefined;
  if (part.tools !== undefined && !(Array.isArray(part.tools) && part.tools.every(isOwnTool))) return "tools that OpenAI runs are refused";
  for (const [field, value] of Object.entries(part)) {
    if (ONLY_READ.has(field)) continue;
    if ((field === "image_url" || field === "file_url") && !(typeof value === "string" && value.startsWith("data:"))) return "images and files by URL are refused";
    const problem = problemIn(value);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** The Cost of one answer from its `usage`, whose input tokens include the cached and the cache-written ones. */
export function costOfUsage(usage: unknown, prices: TokenPrices): Cost {
  const given = isObject(usage) ? usage : {};
  const details = isObject(given.input_tokens_details) ? given.input_tokens_details : {};
  const input = count(given.input_tokens);
  const cacheReadInputTokens = Math.min(count(details.cached_tokens), input);
  const cacheCreationInputTokens = Math.min(count(details.cache_write_tokens), input - cacheReadInputTokens);
  const inputTokens = input - cacheReadInputTokens - cacheCreationInputTokens;
  const outputTokens = count(given.output_tokens);
  return {
    inputTokens,
    outputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    estimatedUsd:
      (inputTokens * prices.input + cacheReadInputTokens * prices.cachedInput + cacheCreationInputTokens * prices.cacheWrite + outputTokens * prices.output) / 1_000_000,
  };
}

/** How a streamed answer can end; each carries the answer's usage, a failed one's too when it has any. */
const ENDINGS = new Set(["response.completed", "response.incomplete", "response.failed"]);

/** Reads a streamed answer (server-sent events) as it passes, and gives the usage of each `response` that ends in it. */
export function usageReader(onUsage: (usage: unknown) => void): (chunk: Buffer) => void {
  const decoder = new TextDecoder();
  let rest = "";
  return (chunk) => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:") || !line.includes('"response.')) continue;
      try {
        const event = JSON.parse(line.slice("data:".length)) as { type?: unknown; response?: { usage?: unknown } };
        if (typeof event.type === "string" && ENDINGS.has(event.type) && isObject(event.response?.usage)) onUsage(event.response.usage);
      } catch {
        // Not JSON: nothing of OpenAI's to count.
      }
    }
  };
}

/**
 * A fake Ollama for tests: an HTTP server on loopback that answers the parts
 * of Ollama's API the factory uses (`GET /api/tags`, `POST /api/show`,
 * `POST /api/chat`), so no real model is needed in CI and no test reaches a
 * real Ollama. It keeps every request it gets, so a test can see exactly
 * what reached the "model".
 *
 * Its chat is scripted: offered `memory_recall` and asked to recall
 * something (`recall: <words>`), it calls that tool, a private read; given a tool's result, it answers from it; asked to
 * fetch a page (`fetch <url>`), it calls `web_fetch`; otherwise it answers
 * `[fake ollama <model>] Local answer to "<request>"`. A test can replace
 * the chat with `chat`.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeOllamaModel {
  readonly name: string;
  /** Whether the model says it can use tools (`capabilities` from /api/show). */
  readonly tools: boolean;
  /** Whether the model says it sees images (`vision` in /api/show's `capabilities`). */
  readonly vision?: boolean;
  /** An Ollama cloud model: /api/tags and /api/show give it a `remote_host`, as Ollama does. */
  readonly remote?: boolean;
}

export interface FakeOllamaMessage {
  readonly role: string;
  readonly content: string;
  readonly tool_calls?: readonly { readonly function: { readonly name: string; readonly arguments: unknown } }[];
  readonly tool_name?: string;
  /** Images the message carries, as base64. */
  readonly images?: readonly string[];
}

export interface FakeOllamaChatRequest {
  readonly model: string;
  readonly messages: readonly FakeOllamaMessage[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}

/** What the fake's chat answers: some text, or tool calls. */
export type FakeOllamaReply = { readonly content: string } | { readonly toolCalls: readonly { readonly name: string; readonly arguments: Record<string, unknown> }[] };

export interface FakeOllamaRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

export interface FakeOllama {
  /** Its address, e.g. http://127.0.0.1:54321. */
  readonly url: string;
  /** Every request it got, in order. */
  readonly requests: FakeOllamaRequest[];
  close(): Promise<void>;
}

export const FAKE_OLLAMA_MODELS: readonly FakeOllamaModel[] = [
  { name: "llama3.2:3b", tools: true },
  { name: "tinyllama:latest", tools: false },
  { name: "gpt-oss:120b-cloud", tools: true, remote: true },
];

/** The fake's tokens for every chat turn: prompt and answer. */
export const FAKE_OLLAMA_TOKENS = { prompt: 42, answer: 7 } as const;

function lastOf(messages: readonly FakeOllamaMessage[], role: string): FakeOllamaMessage | undefined {
  return [...messages].reverse().find((message) => message.role === role);
}

/** The fake's own script: see the module's comment. */
export function scriptedChat(request: FakeOllamaChatRequest): FakeOllamaReply {
  const offered = new Set((request.tools ?? []).map((tool) => tool.function.name));
  const last = request.messages.at(-1);
  if (last?.role === "tool") return { content: `[fake ollama ${request.model}] From ${last.tool_name ?? "a tool"}: ${last.content.slice(0, 400)}` };
  const asked = lastOf(request.messages, "user")?.content ?? "";
  if (/^Reply with the word OK/.test(asked)) return { content: "OK" };
  const page = /fetch (\S+)/i.exec(asked)?.[1];
  if (page !== undefined && offered.has("web_fetch")) return { toolCalls: [{ name: "web_fetch", arguments: { url: page } }] };
  const recall = /\brecall:\s*(.+)$/i.exec(asked)?.[1]?.trim();
  if (recall !== undefined && offered.has("memory_recall")) return { toolCalls: [{ name: "memory_recall", arguments: { query: recall } }] };
  return { content: `[fake ollama ${request.model}] Local answer to "${asked}"` };
}

/** Starts the fake on a free loopback port. */
export async function startFakeOllama(
  options: { readonly models?: readonly FakeOllamaModel[]; readonly chat?: (request: FakeOllamaChatRequest) => FakeOllamaReply } = {},
): Promise<FakeOllama> {
  const models = options.models ?? FAKE_OLLAMA_MODELS;
  const chat = options.chat ?? scriptedChat;
  const requests: FakeOllamaRequest[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    let body = "";
    incoming.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    incoming.on("end", () => {
      const path = (incoming.url ?? "").split("?")[0]!;
      const method = incoming.method ?? "";
      requests.push({ method, path, headers: { ...incoming.headers }, body });
      const json = (status: number, value: unknown) => outgoing.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      let parsed: Record<string, unknown> = {};
      try {
        parsed = body === "" ? {} : (JSON.parse(body) as Record<string, unknown>);
      } catch {
        json(400, { error: "invalid JSON" });
        return;
      }
      const model = models.find((known) => known.name === parsed.model);
      if (method === "GET" && path === "/api/tags") {
        json(200, {
          models: models.map(({ name, remote }) => ({
            name,
            model: name,
            size: remote ? 384 : 2_019_393_189,
            details: { family: "fake" },
            ...(remote && { remote_model: name, remote_host: "https://ollama.com:443" }),
          })),
        });
      } else if (method === "POST" && path === "/api/show") {
        if (model === undefined) json(404, { error: `model '${String(parsed.model)}' not found` });
        else {
          json(200, {
            capabilities: ["completion", ...(model.tools ? ["tools"] : []), ...(model.vision ? ["vision"] : [])],
            details: { family: "fake" },
            ...(model.remote && { remote_model: model.name, remote_host: "https://ollama.com:443" }),
          });
        }
      } else if (method === "POST" && path === "/api/chat") {
        if (model === undefined) {
          json(404, { error: `model '${String(parsed.model)}' not found` });
          return;
        }
        const reply = chat(parsed as unknown as FakeOllamaChatRequest);
        const message =
          "content" in reply
            ? { role: "assistant", content: reply.content }
            : { role: "assistant", content: "", tool_calls: reply.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.arguments } })) };
        json(200, {
          model: model.name,
          created_at: new Date().toISOString(),
          message,
          done: true,
          done_reason: "stop",
          prompt_eval_count: FAKE_OLLAMA_TOKENS.prompt,
          eval_count: FAKE_OLLAMA_TOKENS.answer,
        });
      } else json(404, { error: "not found" });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

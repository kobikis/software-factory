import type { AssistantReport } from "@software-factory/foreman";
import { mkdtempSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startFakeOllama, type FakeOllama } from "../fake-ollama.ts";
import { ProcessAssistant } from "./process-assistant.ts";

const CLAUDE_TOKEN = "sk-ant-oat01-planted-claude-token-local";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** A stand-in for Anthropic's API that records every request: on a local model, it must hear nothing. */
async function recordingProvider() {
  const seen: string[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    seen.push(`${incoming.method} ${incoming.url}`);
    outgoing.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise<void>((done) => server.close(() => done())));
  return { seen, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function fakeOllama(): Promise<FakeOllama> {
  const ollama = await startFakeOllama();
  closers.push(() => ollama.close());
  return ollama;
}

function assistant(env: Record<string, string>) {
  const instance = new ProcessAssistant({
    dataDir: join(realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-local-"))), "assistant"),
    forbiddenDirs: [],
    env: { PATH: process.env.PATH ?? "", ASSISTANT_CONNECTORS: "demo", ...env },
  });
  closers.push(() => instance.stop());
  return instance;
}

async function ask(instance: ProcessAssistant, text: string): Promise<AssistantReport[]> {
  const reports: AssistantReport[] = [];
  await instance.startTask({ taskId: `t-${Math.random()}`, text }, async (report) => void reports.push(report));
  await vi.waitFor(() => expect(["Answered", "Failed"]).toContain(reports.at(-1)?.type), { timeout: 20_000 });
  return reports;
}

describe("the Assistant's process on a local model", () => {
  it("answers from the owner's memory with the local model, and no request reaches a provider, though a Claude token is set", async () => {
    const ollama = await fakeOllama();
    const anthropic = await recordingProvider();
    const instance = assistant({
      ASSISTANT_RUNTIME: "ollama",
      ASSISTANT_OLLAMA_URL: ollama.url,
      ASSISTANT_OLLAMA_MODEL: "llama3.2:3b",
      ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_TOKEN,
      ASSISTANT_ANTHROPIC_API_BASE: anthropic.base,
    });

    expect(await instance.running()).toEqual({ runtime: "ollama", localModel: "llama3.2:3b" });
    await ask(instance, "Note: the release train leaves on Thursday.");
    const reports = await ask(instance, "recall: release train");

    const answer = reports.at(-1);
    expect(answer).toMatchObject({ type: "Answered", result: expect.stringContaining("[fake ollama llama3.2:3b] From memory_recall:") });
    // A local Task costs nothing.
    expect(reports.filter((report) => report.type === "CostReported").at(-1)).toMatchObject({ cost: { estimatedUsd: 0 } });
    // What it read went to the model on this machine, and nowhere else (the second /api/show is the gateway checking the model runs here).
    expect(ollama.requests.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST /api/show", "POST /api/show", "POST /api/chat", "POST /api/chat", "POST /api/chat"]);
    expect(ollama.requests.at(-1)!.body).toContain("memory_recall");
    expect(anthropic.seen).toEqual([]);
    // The gateway never held the Claude token: its Anthropic route has nothing to forward with.
    for (const { headers, body } of ollama.requests) expect(JSON.stringify({ headers, body })).not.toContain(CLAUDE_TOKEN);
  }, 30_000);

  it("refuses an address off this machine in the Assistant, and the gateway never forwards there", async () => {
    const instance = assistant({ ASSISTANT_RUNTIME: "ollama", ASSISTANT_OLLAMA_URL: "http://ollama.example.com:11434", ASSISTANT_OLLAMA_MODEL: "llama3.2:3b" });

    const reports = await ask(instance, "Anything in my mail?");

    expect(reports.at(-1)).toEqual({
      type: "Failed",
      taskId: expect.any(String),
      reason: "The local model's address must be on this machine: http on 127.0.0.1, localhost or [::1], like http://127.0.0.1:11434.",
    });
    expect(instance.gatewayInfo()).toBeUndefined();
  }, 30_000);
});

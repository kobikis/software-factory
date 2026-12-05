import { startFakeOllama, type FakeOllama } from "@software-factory/assistant/fake-ollama";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOllamaCheck } from "./ollama-check";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) await close();
});

async function fake(): Promise<FakeOllama> {
  const ollama = await startFakeOllama();
  closers.push(() => ollama.close());
  return ollama;
}

describe("checking the local model (against the fake Ollama)", () => {
  it("lists the models that run on this machine, leaving out cloud models", async () => {
    const ollama = await fake();

    const result = await createOllamaCheck()(ollama.url);

    expect(result).toEqual({
      ok: true,
      models: ["llama3.2:3b", "tinyllama:latest"],
      message: "Ollama has 2 models on this machine: llama3.2:3b, tinyllama:latest. Pick one, then check again to try it.",
    });
    expect(ollama.requests.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /api/tags"]);
  });

  it("runs one tiny prompt on the picked model, locally, and says which tools work", async () => {
    const ollama = await fake();
    const check = createOllamaCheck();

    const withTools = await check(ollama.url, "llama3.2:3b");
    const withoutTools = await check(ollama.url, "tinyllama:latest");
    const missing = await check(ollama.url, "mistral:7b");

    expect(withTools).toMatchObject({ ok: true, answered: true, tools: true });
    expect((withTools as { message: string }).message).toContain("llama3.2:3b answered a tiny prompt, locally and free. It can use tools: Gmail, Calendar, Drive and memory lookups");
    expect(withoutTools).toMatchObject({ ok: true, answered: true, tools: false });
    expect((withoutTools as { message: string }).message).toContain("It can't use tools, so it answers from the request alone");
    expect((missing as { message: string }).message).toContain("It doesn't have mistral:7b: pull it with `ollama pull mistral:7b`, or pick another.");
    const chat = ollama.requests.find(({ path }) => path === "/api/chat")!;
    expect(JSON.parse(chat.body)).toMatchObject({ model: "llama3.2:3b", messages: [{ role: "user", content: "Reply with the word OK." }], stream: false });
  });

  it("talks to nothing but the address on this machine (fetch spy)", async () => {
    const ollama = await fake();
    const spy = vi.spyOn(globalThis, "fetch");

    await createOllamaCheck()(ollama.url, "llama3.2:3b");

    expect(spy.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([ollama.url, ollama.url, ollama.url]);
  });

  it("says when Ollama isn't answering", async () => {
    const ollama = await fake();
    await closers.pop()!();

    expect(await createOllamaCheck()(ollama.url)).toEqual({
      ok: false,
      status: 502,
      error: `Ollama isn't answering at ${ollama.url}. Start it (\`ollama serve\`), or check the address.`,
    });
  });
});

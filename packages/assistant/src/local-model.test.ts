import * as factory from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { DEFAULT_OLLAMA_URL, isCloudModel, LOCAL_TASK_LIMITS, LOOPBACK_HOSTS, loopbackHttpUrl, ollamaAddressProblem, ollamaBase, ollamaModelProblem } from "./local-model.ts";

const ADDRESSES = [
  "http://127.0.0.1:11434",
  "http://localhost:11434",
  "http://[::1]:11434",
  " http://127.0.0.1:9 ",
  "http://127.0.0.1:11434/",
  "https://127.0.0.1:11434",
  "http://ollama.example.com:11434",
  "http://10.0.0.5:11434",
  "http://192.168.1.2:11434",
  "http://127.0.0.1.nip.io:11434",
  "http://user:pass@127.0.0.1:11434",
  "http://127.0.0.1:11434/api",
  "http://127.0.0.1:11434?x=1",
  "file:///etc/passwd",
  "nonsense",
  42,
];

const MODELS = ["llama3.2", "llama3.2:3b", "qwen3:8b", "hf.co/acme/model:Q4_K_M", "gpt-oss:120b-cloud", "kimi-k2:cloud", "llama3.2 --rm", ":latest", "", 7];

describe("the local model's address and name", () => {
  it("takes only plain http on this machine's loopback", () => {
    const taken = ADDRESSES.filter((address) => ollamaAddressProblem(address) === undefined);
    expect(taken).toEqual(["http://127.0.0.1:11434", "http://localhost:11434", "http://[::1]:11434", " http://127.0.0.1:9 ", "http://127.0.0.1:11434/"]);
    expect(ollamaBase(" http://127.0.0.1:9/ ")).toBe("http://127.0.0.1:9");
    expect(() => ollamaBase("http://ollama.example.com:11434")).toThrow("The local model's address must be on this machine");
  });

  it("knows this machine's loopback as a URL names it: plain http, no user or password", () => {
    expect(["http://127.0.0.1:4100/x", "http://[::1]:9", "https://127.0.0.1:4100", "http://u:p@localhost:1", "http://10.0.0.1:1", "nope"].map((value) => loopbackHttpUrl(value)?.host)).toEqual([
      "127.0.0.1:4100",
      "[::1]:9",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("refuses Ollama's cloud models, which send the prompt to ollama.com", () => {
    expect(MODELS.filter((model) => ollamaModelProblem(model) === undefined)).toEqual(["llama3.2", "llama3.2:3b", "qwen3:8b", "hf.co/acme/model:Q4_K_M"]);
    expect(isCloudModel("gpt-oss:120b-cloud")).toBe(true);
    expect(ollamaModelProblem("gpt-oss:120b-cloud")).toContain("ollama.com");
  });

  it("keeps the same rules, default and limits as the factory's Connections page", () => {
    expect(DEFAULT_OLLAMA_URL).toBe(factory.DEFAULT_OLLAMA_URL);
    expect(LOCAL_TASK_LIMITS).toEqual(factory.LOCAL_TASK_LIMITS);
    expect(LOOPBACK_HOSTS).toEqual(factory.LOOPBACK_HOSTS);
    for (const address of ADDRESSES) expect(ollamaAddressProblem(address)).toBe(factory.ollamaAddressProblem(address));
    for (const model of MODELS) expect(ollamaModelProblem(model)).toBe(factory.ollamaModelProblem(model));
  });
});

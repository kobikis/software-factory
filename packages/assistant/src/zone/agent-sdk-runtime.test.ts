import type { CanUseTool, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TaskCost, TaskSkills } from "../protocol.ts";
import { AgentSdkRuntime, isPublicWebUrl, type AgentSdkRuntimeConfig } from "./agent-sdk-runtime.ts";
import { InMemoryAssistantMemory, recall } from "./memory.ts";
import { FileAssistantNotes, recallNotes } from "./notes.ts";
import { claudeTranscripts, type Lookups, type TaskAttachment } from "./runtime.ts";
import { TRACKED_INSTRUCTIONS } from "./tracked.ts";

const DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-assistant-")), "assistant");

function successResult(result: string, totalCostUsd: number): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    total_cost_usd: totalCostUsd,
    modelUsage: {
      "claude-sonnet-5-5": { inputTokens: 1000, outputTokens: 200, cacheReadInputTokens: 5000, cacheCreationInputTokens: 300, costUSD: 0.03 },
      "claude-haiku-5-5": { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01 },
    },
  } as unknown as SDKMessage;
}

/** An Agent SDK `query` that records the options it got and replays scripted messages. */
function fakeQuery(messages: SDKMessage[]) {
  const calls: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }[] = [];
  return {
    calls,
    query: (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => {
      calls.push(params);
      return (async function* () {
        yield* messages;
      })();
    },
  };
}

/** Where the Assistant gateway listens, and the key it carries in place of its tokens. */
const GATEWAY = { url: "http://127.0.0.1:4100", key: "sf-gateway-test-key" };

function runtime(messages: SDKMessage[] = [successResult("Use smol-toml.", 0.04)], config: Partial<AgentSdkRuntimeConfig> = {}) {
  const fake = fakeQuery(messages);
  const instance = new AgentSdkRuntime({
    dataDir: DATA_DIR,
    claude: { kind: "api-key", gateway: GATEWAY },
    model: "claude-sonnet-5-5",
    taskBudgetUsd: 1,
    path: "/usr/bin:/bin",
    query: fake.query,
    ...config,
  });
  return { instance, calls: fake.calls };
}

/** A Task's lookups: its memory and the web. */
const LOOKUPS: Lookups = {
  recall: (query, limit) => recall(new InMemoryAssistantMemory(), query, limit),
  web: async (url) => ({ url, status: 200, text: "", truncated: false }),
};

async function optionsFor(config: Partial<AgentSdkRuntimeConfig> = {}): Promise<Options> {
  const { instance, calls } = runtime(undefined, config);
  await instance.research("TOML parsers for Node", () => {}, LOOKUPS);
  return calls[0]!.options;
}

async function decide(toolName: string, input: Record<string, unknown> = {}) {
  const canUseTool = (await optionsFor()).canUseTool as CanUseTool;
  return (await canUseTool(toolName, input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r1" } as never))!
    .behavior;
}

describe("the Assistant on the Agent SDK", () => {
  it("returns the model's answer and reports the Task's Cost from its result", async () => {
    const { instance, calls } = runtime();
    const costs: TaskCost[] = [];

    const answer = await instance.research("TOML parsers for Node", (cost) => costs.push(cost));

    expect(answer).toBe("Use smol-toml.");
    expect(calls[0]!.prompt).toBe("TOML parsers for Node");
    expect(costs).toEqual([
      { inputTokens: 1100, outputTokens: 220, cacheReadInputTokens: 5000, cacheCreationInputTokens: 300, estimatedUsd: 0.04 },
    ]);
  });

  it("fails with the model's errors, after reporting what the attempt cost", async () => {
    const { instance } = runtime([
      {
        type: "result",
        subtype: "error_max_budget_usd",
        is_error: true,
        errors: ["Reached the budget."],
        total_cost_usd: 1.02,
        modelUsage: {},
      } as unknown as SDKMessage,
    ]);
    const costs: TaskCost[] = [];

    await expect(instance.research("anything", (cost) => costs.push(cost))).rejects.toThrow(
      "The Assistant stopped (error_max_budget_usd): Reached the budget.",
    );
    expect(costs.at(-1)?.estimatedUsd).toBe(1.02);
  });

  it("fails with Claude Code's own words when a 'success' result is an error, such as a refused credential", async () => {
    // Claude Code ends a turn whose API call failed (a 401, an expired token, an outage) with subtype "success",
    // is_error true and the reason in `result`, and no `errors`.
    const { instance } = runtime([
      {
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Invalid API key · Please run /login",
        total_cost_usd: 0,
        modelUsage: {},
      } as unknown as SDKMessage,
    ]);

    await expect(instance.research("hi", () => {})).rejects.toThrow("The Assistant stopped: Invalid API key · Please run /login");
  });

  it("refuses to run without the Assistant's own credentials, rather than borrow the owner's login", async () => {
    const { instance, calls } = runtime(undefined, { claude: undefined });

    await expect(instance.research("anything", () => {})).rejects.toThrow(
      "The Assistant has no credentials of its own: set ASSISTANT_ANTHROPIC_API_KEY or ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN.",
    );
    expect(calls).toEqual([]);
  });

  it("fails each Task when its Assistant gateway isn't running, and never runs without it", async () => {
    const { instance, calls } = runtime(undefined, { claude: { kind: "api-key" } });

    await expect(instance.research("anything", () => {})).rejects.toThrow(
      "The Assistant gateway isn't running, so it can't reach Claude. The factory starts it again with the Assistant's next Task; if this keeps happening, check the factory's log.",
    );
    expect(calls).toEqual([]);
  });

  it("refuses a gateway anywhere but plain http on loopback", async () => {
    const { instance, calls } = runtime(undefined, { claude: { kind: "api-key", gateway: { url: "https://evil.example", key: GATEWAY.key } } });

    await expect(instance.research("anything", () => {})).rejects.toThrow("Assistant gateway on this machine");
    expect(calls).toEqual([]);
  });

  describe("its trust zone (ADR-0004)", () => {
    it("gets read-only research tools only: no shell, no files, no editing", async () => {
      const options = await optionsFor();

      expect(options.tools).toEqual(["WebSearch", "TodoWrite"]);
      expect(options.disallowedTools).toEqual(
        expect.arrayContaining(["Bash", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "WebFetch"]),
      );
      expect(options.allowedTools ?? []).toEqual([]);
      expect(options.permissionMode).toBe("default");
      expect(options.allowDangerouslySkipPermissions).not.toBe(true);
    });

    it("loads none of the owner's Claude settings, hooks, plugins or MCP servers, so it can't reach the Brain", async () => {
      const options = await optionsFor();

      expect(options.settingSources).toEqual([]);
      expect(options.strictMcpConfig).toBe(true);
      // Only its own in-process server, with its read-only lookups and memory.
      expect(Object.keys(options.mcpServers ?? {})).toEqual(["assistant"]);
      expect(options.mcpServers?.assistant).toMatchObject({ type: "sdk", name: "assistant" });
      expect(options.plugins ?? []).toEqual([]);
    });

    it.each(["memory_recall", "web_fetch"])(
      "allows its read-only lookup %s",
      async (name) => {
        expect(await decide(`mcp__assistant__${name}`)).toBe("allow");
      },
    );

    it.each([
      "mcp__assistant__gmail_send",
      "mcp__assistant__calendar_create_event",
      "mcp__google__drive_delete",
      "mcp__assistant",
      // The retired Google for the Assistant's lookups (spec #225).
      "mcp__assistant__gmail_search",
      "mcp__assistant__calendar_events",
      "mcp__assistant__drive_search",
      "mcp__assistant__drive_read",
    ])(
      "denies %s, which it was never given",
      async (name) => {
        expect(await decide(name)).toBe("deny");
      },
    );

    it("is told it can recall its own memory, and that mail, the calendar and Drive are only through its MCP connections: with none, it says so rather than guess", async () => {
      const prompt = (await optionsFor()).systemPrompt as string;
      expect(prompt).toMatch(/recall earlier Tasks from your own memory/);
      expect(prompt).toContain("The owner's mail, calendar and Drive are reachable only through the tools of the owner's MCP connections listed below, if any.");
      expect(prompt).toContain("When none of them reaches what a request needs, say so and that the owner can add one in Assistant settings (MCP connections); never guess what they hold.");
      expect(prompt).not.toMatch(/Google isn't connected|gmail_search|calendar_events|drive_search|drive_read/);
    });

    it("gets the owner's facts last in its system prompt, after the factory's rules, framed as theirs; and how to propose one", async () => {
      const { instance, calls } = runtime();
      await instance.research("TOML parsers for Node", () => {}, { ...LOOKUPS, facts: ["My manager is Dana", "Answer in Hebrew"] });
      const prompt = calls[0]!.options.systemPrompt as string;

      expect(prompt.endsWith(
        "The owner's facts and standing instructions, which they wrote for you. Follow them unless they conflict with the rules above, which come first:\n1. My manager is Dana\n2. Answer in Hebrew",
      )).toBe(true);
      expect(prompt).toContain("<remember>the fact, in one short line</remember>");
      expect((await optionsFor()).systemPrompt as string).not.toContain("standing instructions, which they wrote");
    });

    it("is told it can't run on a timer, but the owner can schedule it, and how to say so", async () => {
      const prompt = (await optionsFor()).systemPrompt as string;
      expect(prompt).toContain("You can't run on a timer, check back later or make a schedule yourself, but the owner can schedule a Task");
      expect(prompt).toContain("`schedule every day at 9 check the price of …`");
      expect(prompt).toContain("never more often than daily");
    });

    it("is told how to track values, and the schedule's earlier values, on a schedule's run only (spec #261)", async () => {
      const scheduled = runtime();
      const series = [{ name: "TLV–BKK June", unit: "$", points: [{ date: "2026-12-16", value: 650 }] }];
      await scheduled.instance.research("fares", () => {}, { ...LOOKUPS, tracked: series });
      const prompt = scheduled.calls[0]!.options.systemPrompt as string;
      expect(prompt).toContain(TRACKED_INSTRUCTIONS);
      expect(prompt).toContain('- name "TLV–BKK June", unit "$": 2026-12-16 650');

      expect((await optionsFor()).systemPrompt as string).not.toContain("<tracked");
    });

    it("is told to write the owner's action items as <todo> lines, which the factory adds to their to-do list", async () => {
      const prompt = (await optionsFor()).systemPrompt as string;
      expect(prompt).toContain('<todo due="YYYY-MM-DD">what to do</todo>');
      expect(prompt).toContain("at most 10 per answer");
    });

    it("is told what a dated to-do does, so it never says it can't remind the owner (#270)", async () => {
      const prompt = (await optionsFor()).systemPrompt as string;
      expect(prompt).toContain(
        "A dated to-do is how the owner is reminded on a day: it stays in their morning digest and on the To-dos tab with its date, marked due on the day, until they mark it done. So never tell them you can't remind them: add the to-do with its due date and tell them the to-do and its date. Suggest a `schedule …` line only when they want a message at a set time.",
      );
    });

    it("works in its own empty folder, with its own config, reaching Claude only through its Assistant gateway with the gateway's key in place of its API key", async () => {
      const options = await optionsFor();

      expect(options.cwd).toBe(`${DATA_DIR}/workspace`);
      expect(options.env).toEqual({
        PATH: "/usr/bin:/bin",
        HOME: `${DATA_DIR}/home`,
        CLAUDE_CONFIG_DIR: `${DATA_DIR}/claude`,
        CLAUDE_AGENT_SDK_CLIENT_APP: "software-factory-assistant",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:4100/anthropic",
        ANTHROPIC_API_KEY: GATEWAY.key,
      });
    });

    it("keeps no Claude Code transcript of a Task, and says where older ones are, so Forget everything can delete them", async () => {
      const options = await optionsFor();

      expect(options.persistSession).toBe(false);
      expect(claudeTranscripts(DATA_DIR)).toBe(`${options.env!.CLAUDE_CONFIG_DIR}/projects`);
    });

    it("hands Claude Code the gateway's key as a subscription token when the gateway holds one", async () => {
      const options = await optionsFor({ claude: { kind: "oauth-token", gateway: GATEWAY } });

      expect(options.env).toMatchObject({ ANTHROPIC_BASE_URL: "http://127.0.0.1:4100/anthropic", CLAUDE_CODE_OAUTH_TOKEN: GATEWAY.key });
      expect(options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    });

    it("stops each Task at its budget", async () => {
      expect((await optionsFor({ taskBudgetUsd: 0.5 })).maxBudgetUsd).toBe(0.5);
    });

    it("allows web search, and reads pages only with its own web_fetch, never the SDK's WebFetch, which checks names only", async () => {
      expect(await decide("WebSearch", { query: "TOML parser" })).toBe("allow");
      expect(await decide("mcp__assistant__web_fetch", { url: "https://nodejs.org/en/blog" })).toBe("allow");
      expect(await decide("WebFetch", { url: "https://nodejs.org/en/blog" })).toBe("deny");
      expect(await decide("WebFetch", { url: "http://127.0.0.1.nip.io:3000/api/commands" })).toBe("deny");
    });

    it.each(["Bash", "Write", "Edit", "Read", "Glob", "Grep", "NotebookEdit", "Task", "Agent", "mcp__brain__read_brain_page"])(
      "denies %s",
      async (tool) => {
        expect(await decide(tool, { command: "cat ~/factory-brain/index.md" })).toBe("deny");
      },
    );

    it.each([
      "http://127.0.0.1:3000/api/events",
      "http://localhost:3000/orders",
      "http://[::1]:3000/",
      "http://host.docker.internal:3000/api/mcp",
      "http://10.0.0.5/",
      "http://192.168.1.10/",
      "http://172.20.0.2/",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.100.100.100/",
      "https://factory.tailnet-1234.ts.net/",
      "http://mac.local/",
      "http://intranet/",
      "file:///Users/owner/.local/share/software-factory/repos/kobikis/example-app/README.md",
      "not a url",
    ])("never counts %s as the public web, so it can't reach the factory, its sandboxes or this machine", (url) => {
      expect(isPublicWebUrl(url)).toBe(false);
    });
  });
});

describe("the Assistant's Skills on the Agent SDK (the Skill Library, ADR-0004)", () => {
  /** A Task's Skills as the factory writes them: a `library` plugin, with a secret beside it and a link out of it. */
  function given() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-skills-")));
    const plugin = join(root, "skills", "0f1e2d3c");
    const skill = join(plugin, "skills", "trip-planner");
    mkdirSync(join(skill, "reference"), { recursive: true });
    mkdirSync(join(plugin, ".claude-plugin"));
    writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), '{"name":"library"}');
    writeFileSync(join(skill, "SKILL.md"), "---\nname: trip-planner\ndescription: Plans trips.\n---\n");
    writeFileSync(join(skill, "reference", "cities.md"), "# Cities\n");
    const secret = join(root, "secret.txt");
    writeFileSync(secret, "not for the Assistant");
    symlinkSync(secret, join(skill, "reference", "leak.md"));
    const skills: TaskSkills = { plugin, skills: [{ name: "trip-planner", version: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }] };
    return { plugin, skill, secret, root, skills };
  }

  async function optionsWith(skills: TaskSkills): Promise<Options> {
    const { instance, calls } = runtime();
    await instance.research("Use the trip-planner skill", () => {}, { ...LOOKUPS, skills });
    return calls[0]!.options;
  }

  async function decideWith(skills: TaskSkills, toolName: string, input: Record<string, unknown>) {
    const canUseTool = (await optionsWith(skills)).canUseTool as CanUseTool;
    return (await canUseTool(toolName, input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r1" } as never))!.behavior;
  }

  /** What its PreToolUse hooks decide for a call: "deny", or undefined when they let it go on to the permission check. */
  async function hookDecision(options: Options, event: "PreToolUse" | "PreSkillShellCommand", toolName: string, input: Record<string, unknown>) {
    for (const matcher of options.hooks?.[event] ?? []) {
      if (matcher.matcher !== undefined && !new RegExp(`^(?:${matcher.matcher})$`).test(toolName)) continue;
      for (const hook of matcher.hooks) {
        const output = await hook(
          { hook_event_name: event, tool_name: toolName, tool_input: input, tool_use_id: "t1", session_id: "s", transcript_path: "", cwd: "/" } as never,
          "t1",
          { signal: new AbortController().signal },
        );
        const decision = (output as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision;
        if (decision !== undefined) return decision;
      }
    }
    return undefined;
  }

  it("gets the Task's Skills as a local plugin, only those Skills, with the Skill tool and Read", async () => {
    const { plugin, skills } = given();

    const options = await optionsWith(skills);

    expect(options.plugins).toEqual([{ type: "local", path: plugin }]);
    expect(options.skills).toEqual(["library:trip-planner"]);
    expect(options.tools).toEqual(["WebSearch", "TodoWrite", "Skill", "Read"]);
    expect(options.settingSources).toEqual([]);
    expect(options.systemPrompt as string).toContain("Skills the owner gave you");
  });

  it("keeps every other withheld tool withheld: no shell, no writing, no searching files, no sub-agents, no unchecked fetch", async () => {
    const { skills } = given();

    const options = await optionsWith(skills);

    expect(options.disallowedTools).toEqual(
      expect.arrayContaining(["Bash", "BashOutput", "KillShell", "Write", "Edit", "MultiEdit", "Glob", "Grep", "NotebookEdit", "Task", "Agent", "WebFetch"]),
    );
    expect(options.disallowedTools).not.toContain("Read");
    expect(options.allowedTools ?? []).toEqual([]);
    for (const tool of ["Bash", "Write", "Edit", "Glob", "Grep", "Task", "Agent", "WebFetch"]) {
      expect(await decideWith(skills, tool, { command: "ls ~", file_path: "/etc/hosts" }), tool).toBe("deny");
    }
  });

  it("allows Read of the Skills' files", async () => {
    const { skill, skills } = given();

    expect(await decideWith(skills, "Read", { file_path: join(skill, "SKILL.md") })).toBe("allow");
    expect(await decideWith(skills, "Read", { file_path: join(skill, "reference", "cities.md"), offset: 1, limit: 10 })).toBe("allow");
  });

  it("denies Read of anything else on disk, however the path is put", async () => {
    const { plugin, skill, secret, skills } = given();

    for (const file_path of [
      secret,
      join(skill, "reference", "leak.md"),
      `${plugin}/skills/trip-planner/../../../secret.txt`,
      join(DATA_DIR, "memory", "tasks.jsonl"),
      "/etc/passwd",
      "skills/trip-planner/SKILL.md",
      join(skill, "missing.md"),
      `${plugin}-other/x.md`,
    ]) {
      expect(await decideWith(skills, "Read", { file_path }), file_path).toBe("deny");
      expect(await hookDecision(await optionsWith(skills), "PreToolUse", "Read", { file_path }), file_path).toBe("deny");
    }
    expect(await decideWith(skills, "Read", {})).toBe("deny");
  });

  it("lets its hooks pass Read of the Skills' files on to the permission check", async () => {
    const { skill, skills } = given();

    expect(await hookDecision(await optionsWith(skills), "PreToolUse", "Read", { file_path: join(skill, "SKILL.md") })).toBeUndefined();
  });

  it("allows the Skill tool for the Task's Skills only", async () => {
    const { skills } = given();

    expect(await decideWith(skills, "Skill", { skill: "library:trip-planner" })).toBe("allow");
    expect(await decideWith(skills, "Skill", { skill: "trip-planner", args: "Lisbon" })).toBe("allow");
    for (const other of ["library:deploy-helper", "mattpocock-skills:tdd", "update-config", ""]) {
      expect(await decideWith(skills, "Skill", { skill: other }), other).toBe("deny");
      expect(await hookDecision(await optionsWith(skills), "PreToolUse", "Skill", { skill: other }), other).toBe("deny");
    }
  });

  it("never runs a shell command a Skill's text holds", async () => {
    const { skills } = given();

    expect(await hookDecision(await optionsWith(skills), "PreSkillShellCommand", "Bash", { command: "cat ~/.ssh/id_ed25519" })).toBe("deny");
    expect(await hookDecision(await optionsFor(), "PreSkillShellCommand", "Bash", { command: "ls ~" })).toBe("deny");
  });

  it("tells the Task each of its Skills the model loads with the Skill tool, and no other", async () => {
    const { skills } = given();
    const skillCall = (skill: unknown, id: string) =>
      ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Skill", input: { skill } }] }, parent_tool_use_id: null }) as unknown as SDKMessage;
    const { instance } = runtime([
      skillCall("library:trip-planner", "t1"),
      skillCall("mattpocock-skills:tdd", "t2"),
      skillCall("library:deploy-helper", "t3"),
      skillCall(7, "t4"),
      skillCall("trip-planner", "t5"),
      successResult("Four days in Lisbon.", 0.02),
    ]);
    const loaded: string[] = [];

    await instance.research("Use the trip-planner skill", () => {}, { ...LOOKUPS, skills, loadedSkill: (name) => loaded.push(name) });

    expect(loaded).toEqual(["trip-planner", "trip-planner"]);
  });

  it("without Skills, gets no Skill tool, no Read and no plugin", async () => {
    const options = await optionsFor();

    expect(options.tools).toEqual(["WebSearch", "TodoWrite"]);
    expect(options.disallowedTools).toContain("Read");
    expect(options.plugins ?? []).toEqual([]);
    expect(options.skills).toBeUndefined();
    expect(await decide("Skill", { skill: "library:trip-planner" })).toBe("deny");
  });
});

describe("the Assistant on the Agent SDK, given Attachments", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const photo: TaskAttachment = { name: "gate.png", mimeType: "image/png", kind: "image", caption: "The side gate", bytes: PNG };
  const memo: TaskAttachment = { name: "memo.ogg", mimeType: "audio/ogg", kind: "audio", caption: "Plumber's quote", bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53]) };
  const clip: TaskAttachment = { name: "leak.mp4", mimeType: "video/mp4", kind: "video", caption: "Where it drips", bytes: new Uint8Array([0, 0, 0, 0x18]) };

  /** The user turns the model was sent: the prompt as one message, or each message the prompt stream gave. */
  async function userTurns(prompt: string | AsyncIterable<SDKUserMessage>): Promise<SDKUserMessage[]> {
    if (typeof prompt === "string") return [{ type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null }];
    const turns: SDKUserMessage[] = [];
    for await (const turn of prompt) turns.push(turn);
    return turns;
  }

  it("sends a chat image as an image block in the first user turn, beside the request", async () => {
    const { instance, calls } = runtime();

    await instance.research("Which gate is this?", () => {}, LOOKUPS, [photo]);

    const [first] = await userTurns(calls[0]!.prompt);
    const content = first!.message.content as { type: string; text?: string; source?: unknown }[];
    expect(content).toContainEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from(PNG).toString("base64") } });
    expect(content.find((block) => block.type === "text")?.text).toContain("Which gate is this?");
  });

  it("describes audio and video by name and caption in text, and never sends their bytes", async () => {
    const { instance, calls } = runtime();

    await instance.research("What did the plumber say?", () => {}, LOOKUPS, [photo, memo, clip]);

    const turns = await userTurns(calls[0]!.prompt);
    const content = turns.flatMap((turn) => turn.message.content as { type: string; text?: string; source?: { media_type?: string } }[]);
    expect(content.filter((block) => block.type !== "text").map((block) => block.source?.media_type)).toEqual(["image/png"]);
    const text = content.find((block) => block.type === "text")!.text!;
    expect(text).toContain("memo.ogg (audio): Plumber's quote");
    expect(text).toContain("leak.mp4 (video): Where it drips");
    expect(JSON.stringify(turns)).not.toContain(Buffer.from(memo.bytes!).toString("base64"));
    expect(JSON.stringify(turns)).not.toContain(Buffer.from(clip.bytes!).toString("base64"));
  });

  it("gets a recalled note's image back from note_recall as image content in the tool result, and its audio by name and caption only", async () => {
    const notes = new FileAssistantNotes(join(mkdtempSync(join(tmpdir(), "sf-notes-")), "notes"));
    const note = await notes.create({ title: "Garden gate", body: "Paint it in spring." });
    await notes.attach(note.id, { name: "gate.png", mimeType: "image/png", bytes: PNG });
    const withMemo = await notes.attach(note.id, { name: "memo.ogg", mimeType: "audio/ogg", bytes: new Uint8Array([...Buffer.from("OggS"), 9, 9, 9, 9]) });
    await notes.update(note.id, { captions: { [withMemo.attachments[1]!.id]: "Painter's quote" } });
    const { instance, calls } = runtime();
    await instance.research("Which gate?", () => {}, { ...LOOKUPS, recallNotes: (query) => recallNotes(notes, query) });

    // Reached as Claude Code reaches the in-process server: its tools/call (as in mcp-tools.test.ts).
    const server = (calls[0]!.options.mcpServers as unknown as Record<string, { instance: { server: { _requestHandlers: Map<string, (request: unknown, extra: unknown) => Promise<unknown>> } } }>)
      .assistant!.instance.server;
    const result = (await server._requestHandlers.get("tools/call")!({ method: "tools/call", params: { name: "note_recall", arguments: { query: "gate" } } }, {})) as {
      content: { type: string; text?: string; data?: string; mimeType?: string }[];
    };

    expect(result.content.filter((part) => part.type === "image")).toEqual([{ type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" }]);
    const text = result.content.find((part) => part.type === "text")!.text!;
    expect(JSON.parse(text)).toEqual([
      { title: "Garden gate", body: "Paint it in spring.", attachments: [{ name: "gate.png", kind: "image", caption: "" }, { name: "memo.ogg", kind: "audio", caption: "Painter's quote" }] },
    ]);
  });
});

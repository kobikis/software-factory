# The Assistant runs on the Claude Agent SDK, not LangChain Deep Agents

Status: Superseded (2026-12-19): the Assistant moved to kobikis/qbot.

The Assistant's Claude runtime is the Claude Agent SDK, which runs Claude Code as a child process. It sits behind the `AssistantRuntime` interface, next to the hand-written Ollama runtime (ADR-0013). We considered moving it to LangChain's Deep Agents (the `deepagents` npm package, built on LangGraph) and kept the SDK. The main reason is the shape of the trust zone. ADR-0004 gives the Assistant no shell, no files and no sub-agents. The SDK lets us start from nothing and allow tools one at a time. Deep Agents starts with those capabilities built in, and we would have to hide them.

## Considered Options

**Deep Agents.** It is a harness that comes with a virtual filesystem (`ls`, `read_file`, `write_file`, `edit_file`, `glob`, `grep`), a `task` tool for sub-agents, summarization, optional planning, pluggable backends and human-in-the-loop interrupts. It works with any model provider, including Anthropic, OpenAI, Gemini, Bedrock and Ollama. Since `deepagents` 1.7 it also loads Agent Skills (`SKILL.md`): it adds each Skill's description to the prompt, then reads the full file when the Skill fits. We turned it down for four reasons.

- **Its file tools can only be hidden, not removed.** The file tools come from its FilesystemMiddleware, and the docs say removing that middleware is "intentionally rejected". `excludedTools` only hides the tools from the model, and the middleware stays. The general-purpose sub-agent goes only through a harness profile setting. A backend's permission rules allow any operation that no rule matches, and `FilesystemBackend` limits paths to its root only when `virtualMode` is on, which is off by default. So the Assistant's limits would rest on keeping every one of those settings right through each upgrade. Today they rest on an allow-list in our own code.
- **It would put a large dependency tree in the zone that reads private data.** `@software-factory/assistant` depends on three packages: the SDK, the Foreman and `zod`. Deep Agents needs `deepagents`, `langchain`, `@langchain/core`, `@langchain/langgraph` and a provider package. That code would sit in the process that reads the owner's mail, documents and GitHub notifications. The repo treats every dependency as a deliberate choice: install scripts are off and only an allow-list runs.
- **The factory would use a different agent.** Factory Runs are Claude Code in a sandbox (ADR-0001). The Assistant on the SDK is the same Claude Code, so both trust zones have the same tool names, the same stream format and the same way of loading a Skill. A Skill in the Skill Library (spec #128) is delivered to both as a local plugin: `--plugin-dir` in a sandbox and the SDK's `plugins` option for the Assistant. On Deep Agents, a Skill would load and behave differently in each trust zone.
- **What it adds, the Assistant already has or mustn't have.**
  - *Any provider:* the local-model case already has its own runtime (ADR-0013), which reuses the same `researchOnly` tool check.
  - *Human-in-the-loop interrupts:* the Assistant's approvals go through the Inbox, and the gateway carries out an approved write (ADR-0015), so nothing in the Assistant's own process needs to pause for approval.
  - *Sub-agents, file writing and a shell:* ADR-0004 withholds them.

**The Claude Agent SDK (chosen).** `AgentSdkRuntime` passes these options:

- `tools: ["WebSearch", "TodoWrite"]`, so no other built-in tool is offered (TodoWrite, added by #265, is Claude Code's checklist for a long job: it keeps the list in the model's context and reads or changes nothing);
- `disallowedTools` for the withheld tools;
- `canUseTool`, which checks every call against the allow-list, then refuses a third call of a tool with the same arguments, and any call after a Task's 40th (#265);
- `settingSources: []` and `strictMcpConfig: true`, so none of the owner's own Claude settings, hooks, plugins or MCP servers load.

Claude Code takes `ANTHROPIC_BASE_URL`, so Claude calls go through the Assistant gateway and no token is ever in the Assistant's process (ADR-0004 amendment). For the Skill Library, the SDK's `plugins` option, the Skill tool and a `canUseTool` rule that allows `Read` only under the Skills path are all it takes (#131).

## Consequences

The Assistant follows Claude Code's releases, with the SDK pinned to an exact version. Each Task starts a Claude Code process, which is heavier than an in-process loop. Running a model from another hosted provider (not Claude, not local) would need a new runtime. That runtime could be built on Deep Agents behind `AssistantRuntime` without touching the Foreman or the Surfaces. To be accepted, it would have to:

- build its tool list as an allow-list, hiding every Deep Agents tool except the Skill-reading path;
- remove the general-purpose sub-agent;
- reach its model only through the gateway;
- pass the same trust-zone tests as `agent-sdk-runtime.test.ts`.

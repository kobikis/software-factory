import { GitBrainStore } from "@software-factory/brain-git";
import { createForeman, systemClock, type AgentRunner, type BrainStore, type Foreman } from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts, InMemoryBrainStore } from "@software-factory/foreman/fakes";
import { sandcastleAgentRunnerFromEnv } from "@software-factory/agent-runner-sandcastle";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock, the agent runner and the Brain is still an in-memory fake.
// The agent runner is a canned PM that asks two grilling rounds, then writes a
// canned spec, unless FACTORY_AGENT_RUNNER=sandcastle selects the real one
// (Claude Code in Docker). The Brain is a git repo at FACTORY_BRAIN_PATH, or in
// memory if that isn't set.
const holder = globalThis as typeof globalThis & {
  __softwareFactoryForeman?: Foreman;
  __softwareFactoryBrain?: BrainStore;
};

/** The Brain the Foreman commits to. The Brain browser reads it; only the Foreman writes it. */
export function getBrainStore(): BrainStore {
  const path = process.env.FACTORY_BRAIN_PATH?.trim();
  holder.__softwareFactoryBrain ??= path ? new GitBrainStore({ path }) : new InMemoryBrainStore();
  return holder.__softwareFactoryBrain;
}

function agentRunner(): AgentRunner {
  return process.env.FACTORY_AGENT_RUNNER === "sandcastle"
    ? sandcastleAgentRunnerFromEnv(process.env)
    : new CannedGrillingAgentRunner();
}

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman({
    ...createFakePorts(),
    agentRunner: agentRunner(),
    brainStore: getBrainStore(),
    clock: systemClock,
  });
  return holder.__softwareFactoryForeman;
}

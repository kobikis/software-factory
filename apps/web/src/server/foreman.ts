import { createForeman, systemClock, type AgentRunner, type Foreman } from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts } from "@software-factory/foreman/fakes";
import { sandcastleAgentRunnerFromEnv } from "@software-factory/agent-runner-sandcastle";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock and the agent runner is still an in-memory fake.
// The agent runner is a canned PM that asks two grilling rounds, then writes a
// canned spec, unless FACTORY_AGENT_RUNNER=sandcastle selects the real one
// (Claude Code in Docker).
const holder = globalThis as typeof globalThis & { __softwareFactoryForeman?: Foreman };

function agentRunner(): AgentRunner {
  return process.env.FACTORY_AGENT_RUNNER === "sandcastle"
    ? sandcastleAgentRunnerFromEnv(process.env)
    : new CannedGrillingAgentRunner();
}

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman({
    ...createFakePorts(),
    agentRunner: agentRunner(),
    clock: systemClock,
  });
  return holder.__softwareFactoryForeman;
}

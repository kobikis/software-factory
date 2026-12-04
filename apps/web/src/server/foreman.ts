import { createForeman, systemClock, type AgentRunner, type Foreman } from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts } from "@software-factory/foreman/fakes";
import { sandcastleAgentRunnerFromEnv } from "@software-factory/agent-runner-sandcastle";
import { settingsFromEnv } from "./settings-from-env";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock and the agent runner is still an in-memory fake.
// The agent runner is canned unless FACTORY_AGENT_RUNNER=sandcastle selects the
// real one (Claude Code in Docker): the canned PM asks two grilling rounds,
// writes a canned spec and cuts canned Tickets, and each canned Ticket Run
// finishes after a second. The Settings start from the env file; the owner
// edits them on the Settings screen.
const holder = globalThis as typeof globalThis & { __softwareFactoryForeman?: Foreman };

function agentRunner(): AgentRunner {
  return process.env.FACTORY_AGENT_RUNNER === "sandcastle"
    ? sandcastleAgentRunnerFromEnv(process.env)
    : new CannedGrillingAgentRunner();
}

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman(
    {
      ...createFakePorts(),
      agentRunner: agentRunner(),
      clock: systemClock,
    },
    { settings: settingsFromEnv(process.env) },
  );
  return holder.__softwareFactoryForeman;
}

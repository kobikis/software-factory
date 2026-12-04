import {
  createForeman,
  DEFAULT_MAX_CONCURRENT_RUNS,
  systemClock,
  type AgentRunner,
  type Foreman,
} from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts } from "@software-factory/foreman/fakes";
import { sandcastleAgentRunnerFromEnv } from "@software-factory/agent-runner-sandcastle";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Every port except the clock and the agent runner is still an in-memory fake.
// The agent runner is canned unless FACTORY_AGENT_RUNNER=sandcastle selects the
// real one (Claude Code in Docker): the canned PM asks two grilling rounds,
// writes a canned spec and cuts canned Tickets, and each canned Ticket Run
// finishes after a second.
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
    { maxConcurrentRuns: maxConcurrentRuns(process.env.FACTORY_MAX_CONCURRENT_RUNS) },
  );
  return holder.__softwareFactoryForeman;
}

/** FACTORY_MAX_CONCURRENT_RUNS: a positive whole number, or the default when unset or invalid. */
function maxConcurrentRuns(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_MAX_CONCURRENT_RUNS;
  const parsed = Number(value);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  console.error(`Ignoring FACTORY_MAX_CONCURRENT_RUNS=${value}: it must be a positive whole number.`);
  return DEFAULT_MAX_CONCURRENT_RUNS;
}

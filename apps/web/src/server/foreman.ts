import { createForeman, DEFAULT_MAX_CONCURRENT_RUNS, systemClock, type Foreman } from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts } from "@software-factory/foreman/fakes";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Until real adapters land, every port except the clock is an in-memory fake,
// and the agents are canned: the PM asks two grilling rounds, writes a canned
// spec and cuts canned Tickets, and each Ticket Run finishes after a second.
const holder = globalThis as typeof globalThis & { __softwareFactoryForeman?: Foreman };

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman(
    {
      ...createFakePorts({ agentRunner: new CannedGrillingAgentRunner() }),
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

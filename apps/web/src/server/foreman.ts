import { createForeman, systemClock, type Foreman } from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts } from "@software-factory/foreman/fakes";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Until real adapters land, every port except the clock is an in-memory fake,
// and the PM is a canned one that asks two grilling rounds, then writes a canned spec.
const holder = globalThis as typeof globalThis & { __softwareFactoryForeman?: Foreman };

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman({
    ...createFakePorts({ agentRunner: new CannedGrillingAgentRunner() }),
    clock: systemClock,
  });
  return holder.__softwareFactoryForeman;
}

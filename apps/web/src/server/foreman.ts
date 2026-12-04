import { GitBrainStore } from "@software-factory/brain-git";
import { createForeman, systemClock, type BrainStore, type Foreman } from "@software-factory/foreman";
import { CannedGrillingAgentRunner, createFakePorts, InMemoryBrainStore } from "@software-factory/foreman/fakes";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// The Brain is a git repo at FACTORY_BRAIN_PATH, or in memory if that isn't set.
// Until real adapters land, the other ports except the clock are in-memory
// fakes, and the PM is a canned one that asks two grilling rounds, then writes a canned spec.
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

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman({
    ...createFakePorts({ agentRunner: new CannedGrillingAgentRunner() }),
    brainStore: getBrainStore(),
    clock: systemClock,
  });
  return holder.__softwareFactoryForeman;
}

import { createForeman, systemClock, type Foreman } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";

// Composition root: the one Foreman for this process, shared by every route.
// Kept on globalThis so dev-mode module reloads don't fork it.
// Until real adapters land, every port except the clock is an in-memory fake.
const holder = globalThis as typeof globalThis & { __softwareFactoryForeman?: Foreman };

export function getForeman(): Foreman {
  holder.__softwareFactoryForeman ??= createForeman({ ...createFakePorts(), clock: systemClock });
  return holder.__softwareFactoryForeman;
}

import { InMemoryStateStore } from "./index.ts";
import { stateStoreContract } from "../testing/state-store-contract.ts";

stateStoreContract("InMemoryStateStore", () => {
  const store = new InMemoryStateStore();
  return { store, reopen: () => store };
});

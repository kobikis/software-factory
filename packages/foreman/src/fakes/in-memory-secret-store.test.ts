import { InMemorySecretStore } from "./index.ts";
import { secretStoreContract } from "../testing/secret-store-contract.ts";

secretStoreContract("InMemorySecretStore", () => {
  const store = new InMemorySecretStore();
  return { store, put: async (ref, value) => store.set(ref, value) };
});

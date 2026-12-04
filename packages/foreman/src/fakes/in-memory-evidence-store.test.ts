import { InMemoryEvidenceStore } from "./index.ts";
import { evidenceStoreContract } from "../testing/evidence-store-contract.ts";

evidenceStoreContract("InMemoryEvidenceStore", () => {
  const store = new InMemoryEvidenceStore();
  return { store, save: async (runId, path, content) => store.save(runId, path, content) };
});

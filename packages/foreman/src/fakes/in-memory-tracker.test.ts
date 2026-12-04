import { InMemoryTracker } from "./index.ts";
import { trackerContract } from "../testing/tracker-contract.ts";

trackerContract("InMemoryTracker", () => ({
  tracker: new InMemoryTracker(),
  prepareBranch: async (name) => ({ head: name, base: "main" }),
}));

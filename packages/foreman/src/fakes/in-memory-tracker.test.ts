import { InMemoryTracker } from "./index.ts";
import { trackerContract } from "../testing/tracker-contract.ts";

trackerContract("InMemoryTracker", () => ({
  tracker: new InMemoryTracker(),
  prepareBranch: async (name) => ({ head: name, base: "main" }),
}));

// Each repo with a tracker of its own, as on GitHub: a cross-repo blocker is looked up in the other one.
trackerContract("InMemoryTracker beside another repo's", () => {
  const other = new InMemoryTracker();
  return {
    tracker: new InMemoryTracker({ repos: (repo) => (repo === "kobikis/other-app" ? other : undefined) }),
    prepareBranch: async (name) => ({ head: name, base: "main" }),
    otherRepo: { repo: "kobikis/other-app", tracker: other },
  };
});

import { InMemoryRepo } from "./index.ts";
import { repoContract } from "../testing/repo-contract.ts";

repoContract("InMemoryRepo", () => {
  const repo = new InMemoryRepo();
  const targetRepo = "kobikis/example-app";
  return {
    repo,
    targetRepo,
    defaultBranch: "main",
    commit: (branch, subject, files, base) => repo.commit(targetRepo, branch, subject, files, base),
  };
});

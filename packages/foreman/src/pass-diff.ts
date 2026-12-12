/**
 * How a pass's changes are read for the Diff check: by the agent runner on the
 * host after the Run, and by the finish-check hook in the sandbox before the
 * tests (finish-check-hook-script.ts bundles this), so both scan the same diff.
 */

/** A pass's branch and the branch it started from (the Integration Branch). `HEAD` names the branch the hook stops on. */
export interface PassBranches {
  readonly branch: string;
  readonly baseBranch: string;
}

/**
 * The git arguments for a pass's diff, which the Diff check scans: its
 * branch's commits since it left `baseBranch` (three dots: what the base did
 * since isn't the pass's), renames detected, no context lines, paths as
 * they are, and no diff drivers or text filters a repo could configure.
 */
export function passDiffArgs(work: PassBranches): string[] {
  return ["-c", "core.quotePath=false", "diff", "-M", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", `${work.baseBranch}...${work.branch}`, "--"];
}

/** The git arguments for each of a pass's commits' own diffs, after a `commit <sha>` line each, where the Diff check looks for credentials. */
export function passHistoryArgs(work: PassBranches): string[] {
  return [
    "-c",
    "core.quotePath=false",
    "log",
    "-p",
    "-M",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--format=commit %H",
    `${work.baseBranch}..${work.branch}`,
    "--",
  ];
}

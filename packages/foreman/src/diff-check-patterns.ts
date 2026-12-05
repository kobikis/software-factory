import { Worker } from "node:worker_threads";
import { checkDiffWith, type DiffCheckResult, type DiffCheckRules, type PatternScan, type PatternScanOutcome } from "./diff-check.ts";

/**
 * The Diff check's patterns, tested off the main thread with a time limit
 * (ADR-0014). A Run Recipe's pattern is a regex a repo, or a Retro rule the
 * owner approved, wrote; the parser refuses the shapes known to backtrack
 * forever (diff-check-settings.ts `regexRisk`), and this is the hard bound
 * for anything that slips past it: the agent runner shares the UI server's
 * process, so a regex stuck on one line would freeze the Foreman, the UI and
 * Slack. Here it only stops its worker, and the Diff check reports a
 * `slow-pattern` finding instead of hanging.
 */

/** How long one pass's patterns may take in all, from the worker starting. */
export const PATTERN_SCAN_TIMEOUT_MS = 2000;

/**
 * The worker, as source run with `eval`, so it needs no file of its own that a
 * bundler would have to find: it tests each pattern in turn, saying which it
 * starts and what each matched.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
workerData.forEach((scan, index) => {
  parentPort.postMessage({ started: index });
  const regex = new RegExp(scan.regex, scan.flags);
  const matches = [];
  scan.lines.forEach((line, at) => { if (regex.test(line)) matches.push(at); });
  parentPort.postMessage({ finished: index, matches });
});
`;

type WorkerMessage = { readonly started: number } | { readonly finished: number; readonly matches: readonly number[] };

/**
 * Tests each pattern against its lines in a worker thread, stopping the worker
 * once `timeoutMs` has passed: the pattern it was on is reported as running
 * out of time and those after it as not reached.
 */
export function scanPatternsOffThread(scans: readonly PatternScan[], timeoutMs = PATTERN_SCAN_TIMEOUT_MS): Promise<readonly PatternScanOutcome[]> {
  return new Promise((resolve, reject) => {
    const outcomes: PatternScanOutcome[] = scans.map(() => ({ timedOut: "not reached" }));
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: scans });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    worker.on("online", () => {
      timer = setTimeout(() => settle(() => void worker.terminate().then(() => resolve(outcomes), reject)), timeoutMs);
    });
    worker.on("message", (message: WorkerMessage) => {
      if ("started" in message) outcomes[message.started] = { timedOut: "running" };
      else outcomes[message.finished] = { matches: message.matches };
    });
    worker.on("error", (error) => settle(() => reject(error)));
    worker.on("exit", () => settle(() => resolve(outcomes)));
  });
}

/**
 * The Diff check of a pass (diff-check.ts `checkDiffWith`), with its patterns
 * tested off the main thread, `patternTimeoutMs` at most for the pass.
 */
export function checkDiff(diff: string, rules: DiffCheckRules, history?: string, options: { readonly patternTimeoutMs?: number } = {}): Promise<DiffCheckResult> {
  return checkDiffWith((scans) => scanPatternsOffThread(scans, options.patternTimeoutMs), diff, rules, history);
}

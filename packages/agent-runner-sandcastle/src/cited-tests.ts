import type { CitedTestOutcome, CitedTestsRequest, CitedTestsResult } from "@software-factory/foreman";
import { shellQuote } from "./sandbox-hardening.ts";
import { syncCommand } from "./sync-at-start.ts";

/** What the script starts every result line with, followed by the file's number and how it did. */
const RESULT = "factory-cited-test";

/** What the script's own exit codes mean. */
export const CITED_TESTS_ERRORS: Readonly<Record<number, string>> = {
  3: "Git couldn't tell where the Ticket's branch left the Integration Branch.",
  4: "The commands before the first cited test failed on the old code.",
};

/**
 * Reads one JUnit report into a word: `failed` when a test ran and failed,
 * `passed` when every test that ran passed, else `unknown`. A runner that
 * couldn't load the file reports that as an `<error>` (pytest), or as a failed
 * test named after the file itself, by its path from the root of its project
 * (vitest), so neither counts as a test that ran. Tags inside a test's own output are escaped in XML.
 */
const READ_REPORT = String.raw`tr '\n' ' ' < "$report" | grep -oE '<testcase( [^>]*)?>|<failure|<error|<skipped' | awk -v file="$file" '
function attr(name,   at, rest) { at = index($0, " " name "=\""); if (!at) return ""; rest = substr($0, at + length(name) + 3); return substr(rest, 1, index(rest, "\"") - 1) }
function isfile(name,   from) { if (name == "") return 0; if (name == file) return 1; from = length(file) - length(name); return from > 0 && substr(file, from) == "/" name }
function settle() { if (state == "failed") failed++; else if (state == "passed") passed++ }
/^<testcase/ { settle(); state = "passed"; name = attr("name"); loading = isfile(name); next }
/^<failure/ { if (state != "none") state = loading ? "none" : "failed"; next }
{ if (state != "failed") state = "none" }
END { settle(); print failed ? "failed" : passed ? "passed" : "unknown" }'`;

/**
 * The shell script that runs each cited test file against the code from before
 * the Ticket, from the root of a throwaway worktree at the Ticket's branch:
 * every file the branch changed, but the tests to keep, goes back to how it
 * was where the branch left the Integration Branch (or away, if it is new).
 * Then come the recipe's lines up to the first that names `{file}`, once, and
 * the rest once per file. Nothing is committed.
 */
export function citedTestsScript({ integrationBranch, files, keep, test, sync }: Pick<CitedTestsRequest, "integrationBranch" | "files" | "keep" | "test" | "sync">, folder = "/tmp/factory-cited-tests"): string {
  const lines = test.command.split("\n");
  const first = lines.findIndex((line) => line.includes("{file}"));
  const setUp = lines.slice(0, first).join("\n").trim();
  const each = lines.slice(first).join("\n");
  const report = `${folder}/report.xml`;
  return [
    `mkdir -p ${shellQuote(folder)}; report=${shellQuote(report)}; log=${shellQuote(`${folder}/log`)}`,
    `base=$(git merge-base ${shellQuote(`refs/heads/${integrationBranch}`)} HEAD) || exit 3`,
    `cat > ${shellQuote(`${folder}/keep`)} <<'FACTORY_KEEP'\n${keep.join("\n")}\nFACTORY_KEEP`,
    `git -c core.quotepath=off diff --name-only --no-renames "$base" HEAD | while IFS= read -r changed; do`,
    `grep -Fxq -e "$changed" ${shellQuote(`${folder}/keep`)} && continue`,
    `if git cat-file -e "$base:$changed" 2>/dev/null; then git checkout -q "$base" -- "$changed"; else rm -f -- "$changed"; fi`,
    `done`,
    // The old code's packages, not the ones the Ticket may have changed to.
    ...(sync === undefined ? [] : [`(${syncCommand(sync)})`]),
    ...(setUp === "" ? [] : [`{\n${setUp}\n} > "$log" 2>&1 || exit 4`]),
    ...files.flatMap((file, index) => [
      `file=${shellQuote(file)}; rm -f "$report"`,
      `(\n${each.replaceAll("{file}", () => shellQuote(file)).replaceAll("{report}", () => shellQuote(report))}\n) > "$log" 2>&1 < /dev/null`,
      `if [ -s "$report" ]; then outcome=$(${READ_REPORT}); else outcome=unknown; fi`,
      `echo "${RESULT} ${index} $outcome"`,
    ]),
    "exit 0",
  ].join("\n");
}

/** The script's result lines, as far as it got. */
export function citedTestsResult(output: string, files: readonly string[]): CitedTestsResult["files"] {
  const found: Record<string, CitedTestOutcome> = {};
  for (const [, index, outcome] of output.matchAll(new RegExp(`^${RESULT} (\\d+) (failed|passed|unknown)$`, "gm"))) {
    const file = files[Number(index)];
    if (file !== undefined) found[file] = outcome as CitedTestOutcome;
  }
  return found;
}

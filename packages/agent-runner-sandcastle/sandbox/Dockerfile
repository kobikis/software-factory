# syntax=docker/dockerfile:1
FROM node:22-bookworm

# Install system dependencies
RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y gh \
  && rm -rf /var/lib/apt/lists/*

# Playwright with Chromium and its system libraries: the Verifier exercises the
# booted app with throwaway Playwright scripts, which require("playwright") from any folder.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright NODE_PATH=/usr/local/lib/node_modules
RUN npm install -g playwright@1.65.2 \
  && playwright install --with-deps chromium \
  && chmod -R a+rX /ms-playwright \
  && rm -rf /var/lib/apt/lists/*

# The factory's finish check: a Claude Code Stop hook that won't let an Implementer finish while the
# repo's tests fail. Root-owned managed settings, which a repo's own .claude/settings.json can't disable.
COPY <<'FINISH_CHECK_HOOK' /opt/factory/finish-check.mjs
// The Software Factory's finish check: a Claude Code Stop hook. Installed by the sandbox image; don't edit.
// Bundled from packages/foreman/src/finish-check-stop-hook.ts and the modules it imports; `npm run sandbox:hook` writes it again.
import * as node_child_process from "node:child_process";
import * as node_crypto from "node:crypto";
import * as node_fs from "node:fs";
import * as node_os from "node:os";
import * as node_path from "node:path";
import * as node_worker_threads from "node:worker_threads";

// --- path-globs.ts ---
const module_path_globs = (() => {
/**
 * Repo-relative path globs: the one glob rule the factory reads everywhere,
 * in the permission profiles (roles.ts), the Diff check (which the
 * finish-check hook bundles, finish-check-hook-script.ts), Lens areas and a
 * Ticket's touches (touches.ts).
 *
 * - A leading `./` is dropped, and a trailing `/` means everything under it.
 * - `*` matches any characters within one folder, `?` exactly one.
 * - `**` as a whole segment (`**`, `src/**`, `**\/x.py`) spans folders;
 *   anywhere else it is a `*`.
 * - Every other character is literal, and matching is case-sensitive.
 */

/** One piece of a glob, as `globTokens` reads it. */

/** A glob as the rule reads it: no leading "./", and a trailing "/" means everything under it. */
function normalizeGlob(glob) {
  let path = glob.trim().replace(/^(\.\/)+/, "");
  if (path.endsWith("/")) path = `${path}**`;
  return path;
}

/** The glob's pieces, normalized. */
function globTokens(glob) {
  const pattern = normalizeGlob(glob);
  const tokens = [];
  let index = 0;
  while (index < pattern.length) {
    const atSegmentStart = index === 0 || pattern[index - 1] === "/";
    if (pattern.startsWith("**", index) && atSegmentStart && (index + 2 === pattern.length || pattern[index + 2] === "/")) {
      tokens.push(index + 2 === pattern.length ? { kind: "rest" } : { kind: "folders" });
      index += index + 2 === pattern.length ? 2 : 3;
      continue;
    }
    const char = pattern[index];
    if (char === "*") {
      while (pattern[index + 1] === "*") index += 1;
      tokens.push({ kind: "star" });
    } else tokens.push(char === "?" ? { kind: "one" } : { kind: "char", char });
    index += 1;
  }
  return tokens;
}

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function globPattern(glob) {
  const source = globTokens(glob)
    .map((token) => {
      switch (token.kind) {
        case "char":
          return token.char.replace(REGEX_SPECIAL, "\\$&");
        case "star":
          return "[^/]*";
        case "one":
          return "[^/]";
        case "rest":
          return ".*";
        case "folders":
          return "(?:[^/]+/)*";
      }
    })
    .join("");
  return new RegExp(`^${source}$`);
}

/** Whether `path` matches any of the globs. */
function pathMatchesAny(path, globs) {
  return globs.some((glob) => globPattern(glob).test(path));
}
return { normalizeGlob, globTokens, pathMatchesAny };
})();

// --- telegram-bot.ts ---
const module_telegram_bot = (() => {
/**
 * What every Surface knows about the factory's Telegram bot (README
 * "Telegram"): how a bot token and a Telegram user id look, where the owner
 * makes a bot, and the words the Telegram card says before Connect.
 */

/** @BotFather, where the owner makes the bot and gets its token. */
const TELEGRAM_BOTFATHER_URL = "https://t.me/BotFather";

/** Telegram's guide to making a bot with @BotFather. */
const TELEGRAM_BOT_GUIDE_URL = "https://core.telegram.org/bots/features#botfather";

/** How long a pairing code works, once. */
const TELEGRAM_PAIRING_MINUTES = 10;

/**
 * A bot token as @BotFather hands it out: the bot's id, a colon, then 35 or
 * so letters, digits, `_` and `-`. Only a value of this shape is ever put
 * into a Bot API address.
 */
const BOT_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,80}$/;

/** A Telegram bot token's shape anywhere in a text, for scans that keep tokens out of what Surfaces show. */
const TELEGRAM_TOKEN_PATTERN = /\b\d{5,20}:[A-Za-z0-9_-]{30,80}/;

function isTelegramBotToken(value) {
  return typeof value === "string" && BOT_TOKEN.test(value);
}

/** A Telegram user id: a positive whole number, kept as text. */
function isTelegramUserId(value) {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value);
}

/** A Telegram username, without the `@`: 5 to 32 letters, digits and `_`. */
function isTelegramUsername(value) {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value);
}

/**
 * What the Telegram card says before Connect, plainly: Telegram's servers
 * see the chat, and the digest sent there is a summary.
 */
const TELEGRAM_PRIVACY_NOTE =
  "Telegram bot chats are not end-to-end encrypted: Telegram's servers see everything you and the Assistant say there. The morning digest sent to Telegram is a summary (senders and subjects); full mail contents are never quoted.";

/** What the owner sends the bot to pair, e.g. "/pair K7QX-M2PD". */
function telegramPairCommand(code) {
  return `/pair ${code}`;
}
return { TELEGRAM_BOTFATHER_URL, TELEGRAM_BOT_GUIDE_URL, TELEGRAM_PAIRING_MINUTES, TELEGRAM_TOKEN_PATTERN, isTelegramBotToken, isTelegramUserId, isTelegramUsername, TELEGRAM_PRIVACY_NOTE, telegramPairCommand };
})();

// --- secret-shapes.ts ---
const module_secret_shapes = (() => {
const { TELEGRAM_TOKEN_PATTERN } = module_telegram_bot;

/**
 * Shapes of the secrets connections use (Slack bot and app tokens, Telegram
 * bot tokens, Anthropic keys and tokens, Google refresh and access tokens,
 * Google client secrets, GitHub tokens). Connection state is for Surfaces to show, so
 * anything shaped like one is refused there, wherever it appears. A prefix
 * is enough to refuse a detail; it is too little to call code a credential.
 */
const SECRET_SHAPES = [/xox[a-z]-/i, /xapp-/i, /sk-ant-/i, /\b1\/\/[\w-]{6,}/, /\bya29\./, /GOCSPX-/, TELEGRAM_TOKEN_PATTERN, /github_pat_/i, /\bgh[pousr]_[A-Za-z0-9]/];

/** A kind of credential, and its shape anywhere in a line. */

/**
 * Shapes of credentials in committed text, for the Diff check: the
 * connections' own secret shapes (above), each with the body a real one
 * has, so code that merely checks a prefix (`startsWith("xoxb-")`) isn't
 * one, plus the common credentials of other services.
 */
const CREDENTIAL_SHAPES = [
  { name: "a Slack token", pattern: /\bxox[a-z]-[A-Za-z0-9-]{10,}/ },
  { name: "a Slack app token", pattern: /\bxapp-\d-[A-Za-z0-9-]{10,}/ },
  { name: "an Anthropic key or token", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "a Google refresh token", pattern: /\b1\/\/[\w-]{20,}/ },
  { name: "a Google access token", pattern: /\bya29\.[\w-]{20,}/ },
  { name: "a Google client secret", pattern: /\bGOCSPX-[\w-]{20,}/ },
  { name: "a Telegram bot token", pattern: TELEGRAM_TOKEN_PATTERN },
  { name: "a GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/ },
  { name: "an AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "a Stripe secret key", pattern: /\b[sr]k_live_[0-9A-Za-z]{20,}/ },
  { name: "a private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];
return { SECRET_SHAPES, CREDENTIAL_SHAPES };
})();

// --- text.ts ---
const module_text = (() => {
/**
 * Text helpers every Surface and the Foreman share, so a Cost, a count or an
 * error reads the same everywhere. Plain values only: browser code imports them
 * from `@software-factory/foreman/client`.
 */

/** "$1.25" */
function usd(amount) {
  return `$${amount.toFixed(2)}`;
}

/** Every token a Cost counts, e.g. "12.3k tokens". */
function tokenCount(cost) {
  const total = cost.inputTokens + cost.outputTokens + cost.cacheCreationInputTokens + cost.cacheReadInputTokens;
  const short = total >= 1_000_000 ? `${(total / 1_000_000).toFixed(1)}M` : total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total);
  return `${short} tokens`;
}

/** The full token breakdown, e.g. for a tooltip. */
function tokenBreakdown(cost) {
  return [
    `input ${cost.inputTokens}`,
    `output ${cost.outputTokens}`,
    `cache write ${cost.cacheCreationInputTokens}`,
    `cache read ${cost.cacheReadInputTokens}`,
  ].join(", ");
}

/** What went wrong, for a message: an Error's (or an error-like object's) message, or the thrown value itself. */
function errorText(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}

/** "1 Ticket", "3 Tickets"; or, for a noun that doesn't just take an "s", its plural as given ("2 sandbox retries"). */
function plural(count, noun, nouns = `${noun}s`) {
  return `${count} ${count === 1 ? noun : nouns}`;
}

/** "15:45", 24-hour, or "15:45:02" with seconds: in `timeZone`, or the viewer's own when none is given. */
function clockTime(at, { timeZone, seconds = false } = {}) {
  return new Intl.DateTimeFormat("en-GB", {
    ...(timeZone !== undefined && { timeZone }),
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds && { second: "2-digit" }),
    hourCycle: "h23",
  }).format(new Date(at));
}

/** Items as one phrase: "Gmail", "Gmail and Drive", "Gmail, Calendar and Drive". */
function listed(items) {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
return { usd, tokenCount, tokenBreakdown, errorText, plural, clockTime, listed };
})();

// --- diff-check.ts ---
const module_diff_check = (() => {
const { pathMatchesAny } = module_path_globs;
const { CREDENTIAL_SHAPES } = module_secret_shapes;
const { plural } = module_text;

/**
 * The Diff check (ADR-0014): a deterministic scan of an Implementer pass's
 * changes against the Integration Branch it started from, run by code, no
 * agent, before any Reviewer. The agent runner runs it over the pass's
 * unified diff (`git diff -M -U0`); the Foreman sends a failing pass back.
 *
 * Everything it enforces is data in `DiffCheckRules`, so a Target Repo's Run
 * Recipe can change limits, path classes and its own forbidden patterns
 * (diff-check-settings.ts); only the credential shapes are fixed, and
 * nothing turns them off.
 *
 * A finding names its rule, path and line, never what matched: a credential's
 * value is never shown, logged or stored.
 */

/** What tripped the Diff check. */

/** A finding that fails the pass, or only warns (size and pattern findings, when the rules say so). */

/** One thing the Diff check found. Never carries the text that matched. */

/** The Diff check of one pass, as the runner reports it on the Run. */

/** A fixed text no added line may carry: in any code file, or only in test files. */

/** A Target Repo's own forbidden pattern: no added line in its paths may match it. */

/** What the Diff check enforces, as plain JSON: the defaults, which a Run Recipe can change. */

/** Package managers' lockfiles: generated, so never counted toward size, and a dependency change for the Lenses (lenses.ts). */
const LOCKFILE_GLOBS = [
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/pnpm-lock.yaml",
  "**/bun.lockb",
  "**/Cargo.lock",
  "**/poetry.lock",
  "**/uv.lock",
  "**/Pipfile.lock",
  "**/Gemfile.lock",
  "**/composer.lock",
  "**/go.sum",
];

const DEFAULT_DIFF_CHECK_RULES = {
  markers: [
    ...["@ts-ignore", "@ts-expect-error", "eslint-disable", "# noqa", "# type: ignore", "//nolint"].map(
      (text) => ({ rule: "suppression", text, files: "code" }) ,
    ),
    ...[".skip(", ".only(", "xit(", "xdescribe(", "test.todo("].map((text) => ({ rule: "skipped-test", text, files: "tests" }) ),
  ],
  maxNewFileLines: 500,
  maxChangeLines: 800,
  sizeMode: "fail",
  patterns: [],
  patternMode: "fail",
  testFiles: [
    "**/*.test.*",
    "**/*.spec.*",
    "**/*_test.*",
    "**/test_*.py",
    "**/__tests__/**",
    "**/test/**",
    "**/tests/**",
    "**/spec/**",
    "**/e2e/**",
  ],
  proseFiles: ["**/*.md", "**/*.mdx", "**/*.markdown", "**/*.rst", "**/*.adoc", "**/*.txt"],
  generatedFiles: [
    ...LOCKFILE_GLOBS,
    "**/*.min.js",
    "**/*.min.css",
    "**/__snapshots__/**",
    "**/*.snap",
  ],
  ignoredFiles: [],
  removableTests: [],
};

/** One file of a pass's diff, or of one of its commits. */

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * A path as git prints it in a diff header, unquoted, without its `a/` or
 * `b/`, and without the tab git puts after a `---`/`+++` path with a space.
 */
function headerPath(printed) {
  const raw = printed.endsWith("\t") ? printed.slice(0, -1) : printed;
  const text = raw.startsWith('"') && raw.endsWith('"') ? unquote(raw.slice(1, -1)) : raw;
  return text.replace(/^[ab]\//, "");
}

function unquote(text) {
  return text.replace(/\\(["\\tn])/g, (_, char) => (char === "t" ? "\t" : char === "n" ? "\n" : char));
}

const COMMIT = /^commit ([0-9a-f]{7,64})$/;

/** The files of a unified diff, as `git diff -M -U0` prints it, or of each commit in a `git log -p` with `commit <sha>` lines. */
function parseDiff(diff) {
  const files = [];
  let file;
  let commit;
  /** Lines still due in the current hunk: removed (old side) and added or kept (new side). */
  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    if (file && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith("+")) {
        file.added.push({ line: newLine++, text: line.slice(1) });
        newLeft--;
      } else if (line.startsWith("-")) {
        file.removed++;
        oldLeft--;
      } else if (line.startsWith(" ")) {
        newLine++;
        newLeft--;
        oldLeft--;
      }
      continue;
    }
    const commitLine = COMMIT.exec(line);
    if (commitLine) {
      commit = commitLine[1];
      file = undefined;
      continue;
    }
    if (line.startsWith("diff --git ")) {
      const halves = / b\/(.*)$/.exec(line);
      file = { path: halves ? headerPath(halves[1]) : "", status: "modified", added: [], removed: 0, ...(commit !== undefined && { commit }) };
      files.push(file);
      continue;
    }
    if (!file) continue;
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      newLine = Number(hunk[2]);
      newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
    } else if (line.startsWith("new file mode")) file.status = "added";
    else if (line.startsWith("deleted file mode")) file.status = "deleted";
    else if (line.startsWith("rename to ")) {
      file.status = "renamed";
      file.path = headerPath(line.slice("rename to ".length));
    } else if (line.startsWith("+++ ") && line !== "+++ /dev/null") file.path = headerPath(line.slice(4));
    else if (line.startsWith("--- ") && line !== "--- /dev/null" && file.status === "deleted") file.path = headerPath(line.slice(4));
  }
  return files;
}

const IDENTIFIER = /[A-Za-z0-9_$]/;

/** Where `marker` first appears in `text` as a marker, not inside a longer name (`exit(` isn't `xit(`); -1 if nowhere. */
function markerAt(text, marker) {
  const bounded = IDENTIFIER.test(marker[0]);
  for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + 1)) {
    if (!bounded || at === 0 || !IDENTIFIER.test(text[at - 1])) return at;
  }
  return -1;
}

/** The longest part of a line a pattern is tested against: a longer line is tested on its first this many characters. */
const MAX_SCANNED_LINE = 2000;

/** One pattern and the added lines (each cut to `MAX_SCANNED_LINE`) it must be tested against. */

/** What testing one pattern found: the indexes of its lines that matched, or that time ran out while it ran or before it started. */

/** Tests each pattern against its lines, bounded in time (diff-check-patterns.ts runs them off the main thread). */

/**
 * The Diff check of a pass's unified diff (`git diff -M -U0 <base>...<branch>`)
 * under `rules`, with the Run Recipe's patterns tested by `scanPatterns`, so
 * no regex runs unbounded on the caller's thread: callers use `checkDiff`
 * (diff-check-patterns.ts), which tests them in a worker with a time limit.
 * `history`, each of the pass's commits as `git log -p` prints them after a
 * `commit <sha>` line, is where credentials are looked for when given: a
 * credential a later commit took out of the file is still on the branch.
 * Without it, they are looked for in `diff`.
 */
async function checkDiffWith(scanPatterns, diff, rules, history) {
  const files = parseDiff(diff);
  const findings = [];
  // Credentials first, everywhere: no class of file and no setting lets one through.
  for (const file of history === undefined ? files : parseDiff(history)) {
    const added = file.commit === undefined ? "" : `, added in commit ${file.commit.slice(0, 7)}`;
    for (const { line, text } of file.added) {
      const shape = CREDENTIAL_SHAPES.find(({ pattern }) => pattern.test(text));
      if (shape) findings.push({ rule: "credential", severity: "fail", path: file.path, line, detail: `${shape.name}${added}` });
    }
  }
  const matched = await patternMatches(scanPatterns, files, rules);
  const sizeSeverity = rules.sizeMode;
  let changeLines = 0;
  for (const file of files) {
    const { path } = file;
    if (pathMatchesAny(path, rules.ignoredFiles)) continue;
    const prose = pathMatchesAny(path, rules.proseFiles);
    const test = pathMatchesAny(path, rules.testFiles);
    if (file.status === "deleted" && test && !pathMatchesAny(path, rules.removableTests)) {
      findings.push({ rule: "deleted-test", severity: "fail", path });
    }
    if (!prose) {
      const markers = rules.markers.filter((marker) => marker.files === "code" || test);
      for (const { line, text } of file.added) {
        const marker = markers.find((candidate) => markerAt(text, candidate.text) !== -1);
        if (marker) findings.push({ rule: marker.rule, severity: "fail", path, line, detail: marker.text });
      }
    }
    for (const pattern of rules.patterns) {
      for (const { line } of file.added) {
        if (matched.lines.has(matchKey(pattern.name, file, line))) findings.push({ rule: "pattern", severity: rules.patternMode, path, line, detail: pattern.name });
      }
    }
    if (pathMatchesAny(path, rules.generatedFiles)) continue;
    changeLines += file.added.length + file.removed;
    if (file.status === "added" && file.added.length > rules.maxNewFileLines) {
      findings.push({ rule: "file-too-long", severity: sizeSeverity, path, detail: `${file.added.length} lines; the limit is ${rules.maxNewFileLines}` });
    }
  }
  if (matched.slow !== undefined) findings.push({ rule: "slow-pattern", severity: rules.patternMode, detail: matched.slow });
  if (changeLines > rules.maxChangeLines) {
    findings.push({ rule: "change-too-large", severity: sizeSeverity, detail: `${changeLines} changed lines; the limit is ${rules.maxChangeLines}` });
  }
  return { findings, files: files.length };
}

const matchKey = (pattern, file, line) => `${pattern}\0${file.path}\0${line}`;

/**
 * Which added lines match which pattern, and the pattern that ran out of
 * time, if one did. A pattern looks only at its paths, never at ignored or
 * generated files, and at each line's first `MAX_SCANNED_LINE` characters.
 */
async function patternMatches(scanPatterns, files, rules) {
  const lines = new Set();
  const scanned = files.filter((file) => !pathMatchesAny(file.path, rules.ignoredFiles) && !pathMatchesAny(file.path, rules.generatedFiles));
  const scans = rules.patterns.map((pattern) => {
    const keys = [];
    const texts = [];
    for (const file of scanned.filter((candidate) => pathMatchesAny(candidate.path, pattern.paths))) {
      for (const { line, text } of file.added) {
        keys.push(matchKey(pattern.name, file, line));
        texts.push(text.slice(0, MAX_SCANNED_LINE));
      }
    }
    return { keys, scan: { name: pattern.name, regex: pattern.regex, ...(pattern.flags !== undefined && { flags: pattern.flags }), lines: texts } };
  });
  if (scans.every(({ keys }) => keys.length === 0)) return { lines };
  const outcomes = await scanPatterns(scans.map(({ scan }) => scan));
  const unfinished = (index) => {
    const outcome = outcomes[index];
    return outcome === undefined || "timedOut" in outcome;
  };
  scans.forEach(({ keys }, index) => {
    const outcome = outcomes[index];
    if (outcome !== undefined && "matches" in outcome) for (const match of outcome.matches) lines.add(keys[match]);
  });
  const running = scans.findIndex((_, index) => {
    const outcome = outcomes[index];
    return outcome !== undefined && "timedOut" in outcome && outcome.timedOut === "running";
  });
  // Time ran out on the pattern that was running, or (between two) on the first that didn't finish.
  const slow = scans[running !== -1 ? running : scans.findIndex((_, index) => unfinished(index))]?.scan.name;
  return { lines, ...(slow !== undefined && { slow }) };
}

/** Whether the pass fails its Diff check: any finding that isn't only a warning. */
function diffCheckFailed(result) {
  return result.findings.some((finding) => finding.severity === "fail");
}

const RULE_TEXT = {
  suppression: "a new suppression",
  "skipped-test": "a skipped or focused test",
  "deleted-test": "a deleted test file the Ticket doesn't say to remove",
  credential: "something shaped like a credential",
  "file-too-long": "a new file too long",
  "change-too-large": "too large",
  pattern: "a forbidden pattern",
  "slow-pattern": "a pattern that took too long",
};

/** One finding in words: where, and what the rule saw, never what matched. */
function diffCheckFindingText(finding) {
  if (finding.rule === "slow-pattern") {
    return `The whole change: pattern ${finding.detail} took too long, so the Diff check stopped there: it and any pattern after it weren't fully checked. Simplify it in the Run Recipe.`;
  }
  const where = finding.path === undefined ? "The whole change" : `\`${finding.path}\`${finding.line === undefined ? "" : ` line ${finding.line}`}`;
  const detail =
    finding.detail === undefined ? "" : finding.rule === "suppression" || finding.rule === "skipped-test" ? ` (\`${finding.detail}\`)` : ` (${finding.detail})`;
  const after =
    finding.rule === "credential"
      ? "; its value is never shown. Remove it from the branch's history, not just the file."
      : finding.severity === "warn"
        ? ". A warning."
        : ".";
  return `${where}: ${RULE_TEXT[finding.rule]}${detail}${after}`;
}

/**
 * The Diff check in words, for the Ticket comment, the Run page and the
 * Implementer's next prompt: "Diff check: clean (3 files)." or its findings,
 * numbered, by file and line.
 */
function diffCheckText(result) {
  const failing = result.findings.filter((finding) => finding.severity === "fail").length;
  const warnings = result.findings.length - failing;
  const files = result.files === 0 ? "no files changed" : plural(result.files, "file");
  const heading =
    result.findings.length === 0
      ? `Diff check: clean (${files}).`
      : failing === 0
        ? `Diff check: clean, ${plural(warnings, "warning")} (${files}).`
        : `Diff check: ${plural(result.findings.length, "finding")}.`;
  if (result.findings.length === 0) return heading;
  return [heading, "", ...result.findings.map((finding, index) => `${index + 1}. ${diffCheckFindingText(finding)}`)].join("\n");
}

const REMOVAL = /\b(remove|removes|removing|delete|deletes|deleting|drop|drops|dropping)\b/i;

/**
 * The paths a Ticket's text says to remove, as globs, so the Diff check lets
 * their tests be deleted: each path in backticks on a line that says to
 * remove, delete or drop something. A folder (`src/legacy/`) means
 * everything in it.
 */
function testsToRemove(ticketBody) {
  const paths = [];
  for (const line of ticketBody.split("\n")) {
    if (!REMOVAL.test(line)) continue;
    for (const [, token] of line.matchAll(/`([^`\s]+)`/g)) {
      if (token.startsWith("-") || !/[./]/.test(token)) continue;
      const glob = token.endsWith("/") ? `${token}**` : token;
      if (!paths.includes(glob)) paths.push(glob);
    }
  }
  return paths;
}
return { LOCKFILE_GLOBS, DEFAULT_DIFF_CHECK_RULES, MAX_SCANNED_LINE, checkDiffWith, diffCheckFailed, diffCheckFindingText, diffCheckText, testsToRemove };
})();

// --- diff-check-patterns.ts ---
const module_diff_check_patterns = (() => {
const { Worker } = node_worker_threads;
const { checkDiffWith } = module_diff_check;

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
const PATTERN_SCAN_TIMEOUT_MS = 2000;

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


/**
 * Tests each pattern against its lines in a worker thread, stopping the worker
 * once `timeoutMs` has passed: the pattern it was on is reported as running
 * out of time and those after it as not reached.
 */
function scanPatternsOffThread(scans, timeoutMs = PATTERN_SCAN_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const outcomes = scans.map(() => ({ timedOut: "not reached" }));
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: scans });
    let timer;
    let settled = false;
    const settle = (finish) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    worker.on("online", () => {
      timer = setTimeout(() => settle(() => void worker.terminate().then(() => resolve(outcomes), reject)), timeoutMs);
    });
    worker.on("message", (message) => {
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
function checkDiff(diff, rules, history, options = {}) {
  return checkDiffWith((scans) => scanPatternsOffThread(scans, options.patternTimeoutMs), diff, rules, history);
}
return { PATTERN_SCAN_TIMEOUT_MS, scanPatternsOffThread, checkDiff };
})();

// --- evidence-map.ts ---
const module_evidence_map = (() => {
/**
 * Evidence maps: an Implementer ends its pass with a fenced `evidence-map`
 * block naming, for each of its Ticket's acceptance criteria (by number), the
 * committed test or file that proves it and the commit it is in. The Foreman
 * checks the map against the Ticket and the work on the Ticket's branch (its
 * commits since the Integration Branch) before any Reviewer runs. Plain values only: browser code reads the
 * map through `@software-factory/foreman/client`.
 */

/** The info string of the fenced block an Implementer ends with. */
const EVIDENCE_MAP_FENCE = "evidence-map";

/** One proof of a criterion: a committed file, the commit it is in, and what it shows. */

/** One acceptance criterion of the Ticket, with its proofs. */

/** A checked evidence map: every acceptance criterion of the Ticket, in order, with its proofs. */

/**
 * The Ticket branch's work: its commits the Integration Branch doesn't have
 * yet, by any pass of any attempt, and the files they changed. The only files
 * and commits a map may cite.
 */

/** How a pass's evidence map checked out. Either way, `rest` is the summary without its evidence maps. */

const CRITERIA_HEADING = /^#{1,6}\s+acceptance criteria\s*$/i;
const HEADING = /^#{1,6}\s/;
const CRITERION = /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)(.+?)\s*$/;
const MAP_BLOCK = new RegExp(String.raw`^\`\`\`${EVIDENCE_MAP_FENCE}[^\S\n]*\n([\s\S]*?)^\`\`\`[^\S\n]*$`, "gm");
const PROOF = /^(\d+)[.):]?\s+`?([^\s`]+)`?\s+@\s*([0-9a-fA-F]{7,40})(?:\s+(?:—|–|--?)\s+(.+?))?\s*$/;

/** The Ticket's acceptance criteria, in order: the list items under its "Acceptance criteria" heading. */
function acceptanceCriteria(body) {
  const criteria = [];
  let inSection = false;
  for (const line of body.split("\n")) {
    if (HEADING.test(line)) {
      inSection = CRITERIA_HEADING.test(line.trim());
      continue;
    }
    const item = inSection ? CRITERION.exec(line) : null;
    if (item) criteria.push(item[1]);
  }
  return criteria;
}

/**
 * Reads the last evidence map in an Implementer's summary and checks it
 * (criteria given only by count, as the finish-check hook has them, are empty texts):
 * every criterion has a proof, every cited criterion is the Ticket's, and every
 * cited file and commit is one the Ticket branch's work changed and made.
 */
function checkEvidenceMap(summary, criteria, work) {
  const blocks = [...summary.matchAll(MAP_BLOCK)];
  const rest = summary
    .replace(MAP_BLOCK, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const block = blocks.at(-1);
  if (!block) return { ok: false, rest, problems: [`There is no evidence map: end your final message with a fenced \`\`\`${EVIDENCE_MAP_FENCE} block.`] };
  const lines = block[1].split("\n").map((line) => line.trim());
  if (lines.every((line) => line === "")) return { ok: false, rest, problems: ["The evidence map is empty."] };

  const problems = [];
  const proofs = new Map();
  lines.forEach((line, index) => {
    if (line === "") return;
    const proof = PROOF.exec(line);
    if (!proof) {
      problems.push(`Line ${index + 1} of the evidence map (${JSON.stringify(line)}) doesn't read as "<criterion>. <file> @ <commit>".`);
      return;
    }
    const [, number, path, commit, note] = proof;
    const criterion = Number(number);
    if (criterion < 1 || criterion > criteria.length) {
      problems.push(`Criterion ${criterion} isn't one of the Ticket's ${criteria.length} acceptance criteria.`);
      return;
    }
    if (!work.changedFiles.includes(path)) problems.push(`${path} (criterion ${criterion}) isn't a file this Ticket's branch changed.`);
    const sha = commit.toLowerCase();
    if (!work.commits.some((made) => made.toLowerCase().startsWith(sha))) problems.push(`Commit ${commit} (criterion ${criterion}) isn't on this Ticket's branch, or is already on the Integration Branch.`);
    proofs.set(criterion, [...(proofs.get(criterion) ?? []), { path: path, commit: commit, ...(note !== undefined && { note }) }]);
  });
  criteria.forEach((text, index) => {
    if (!proofs.has(index + 1)) problems.push(`Acceptance criterion ${index + 1}${text === "" ? "" : ` (${JSON.stringify(text)})`} has no proof in the evidence map.`);
  });
  if (problems.length > 0) return { ok: false, rest, problems };
  return { ok: true, rest, map: { criteria: criteria.map((text, index) => ({ number: index + 1, text, proofs: proofs.get(index + 1) })) } };
}

/** "`src/theme.test.ts` @ 1a2b3c4 — saving on change" */
function proofText(proof) {
  return `\`${proof.path}\` @ ${proof.commit}${proof.note === undefined ? "" : ` — ${proof.note}`}`;
}

/** The map in a Reviewer's prompt: each criterion, and under it the proofs to check. */
function evidenceMapForReviewers(map) {
  return [
    "The Implementer's evidence map: each acceptance criterion, and the committed files it says prove it. Check that each proof really proves its criterion, and request changes for one that doesn't:",
    ...map.criteria.flatMap((criterion) => [
      `${criterion.number}. ${criterion.text}`,
      ...criterion.proofs.map((proof) => `   - ${proof.path} @ ${proof.commit}${proof.note === undefined ? "" : ` — ${proof.note}`}`),
    ]),
  ];
}

/** The map as Markdown, for the Ticket's landing comment: one numbered line per criterion, with its proofs. */
function describeEvidenceMap(map) {
  return ["**Evidence map**", "", ...map.criteria.map((criterion) => `${criterion.number}. ${criterion.text}: ${criterion.proofs.map(proofText).join("; ")}`)].join("\n");
}
return { EVIDENCE_MAP_FENCE, acceptanceCriteria, checkEvidenceMap, proofText, evidenceMapForReviewers, describeEvidenceMap };
})();

// --- finish-check-hook.ts ---
const module_finish_check_hook = (() => {
/**
 * The finish check (an idea from thruwire/foreman's stop-hook completion
 * check; no code taken): a Claude Code Stop hook, baked into the sandbox
 * image, that won't let an Implementer finish its Ticket while the Target
 * Repo's tests fail.
 *
 * It runs inside the sandbox only: it reads the Run's test command from the
 * agent process's environment (set by the runner for Implementer Runs, from
 * the Run Recipe on the default branch), runs it in the repo, and never
 * writes to the repo or commits. Before the tests it makes the cheap checks
 * the Foreman makes after the Run, the Diff check and the evidence-map check,
 * so a one-line finding is fixed in the same turn. It keeps its continuation
 * count, and the tree hash the tests last passed on (so it doesn't run them
 * again on an unchanged tree), in a temp folder outside the repo. Each result goes to stderr as one
 * report line, which Claude Code's stream-json carries out as a
 * `hook_response` event.
 *
 * The script itself is finish-check-stop-hook.ts, bundled with the Foreman's
 * own Diff check and evidence-map parser into one file of plain Node by
 * finish-check-hook-script.ts, which the Base image's Dockerfile carries.
 */

/** The environment variable that carries the Run's test command; a Run without it isn't checked. */
const FINISH_CHECK_COMMAND_VAR = "FACTORY_FINISH_CHECK_COMMAND";
/** The environment variable that carries the test command's time limit, in seconds. */
const FINISH_CHECK_TIMEOUT_VAR = "FACTORY_FINISH_CHECK_TIMEOUT_SECONDS";
/** The environment variable that carries the Integration Branch the pass started from, which the Diff check diffs against. */
const FINISH_CHECK_BASE_BRANCH_VAR = "FACTORY_FINISH_CHECK_BASE_BRANCH";
/** The environment variable that carries the pass's Diff check rules, as JSON (`DiffCheckRules`). */
const FINISH_CHECK_DIFF_RULES_VAR = "FACTORY_FINISH_CHECK_DIFF_RULES";
/** The environment variable that carries how many acceptance criteria the Ticket has, which its evidence map must cover. */
const FINISH_CHECK_CRITERIA_VAR = "FACTORY_FINISH_CHECK_CRITERIA";
/**
 * The environment variable that carries the Run Recipe's `## Test (failed
 * first)` command, which reruns only the tests that failed: after a failure
 * the hook runs it first, and the full test command only once it passes.
 */
const FINISH_CHECK_FAILED_FIRST_VAR = "FACTORY_FINISH_CHECK_FAILED_FIRST_COMMAND";
/**
 * The environment variables that carry the tree an earlier pass of the Ticket
 * passed its tests on (`git write-tree` of its worktree), with the test
 * command it ran and when (ISO-8601). Kept by the Foreman, outside the
 * sandbox; the hook skips the tests when the worktree's tree and the command match.
 */
const FINISH_CHECK_PASSED_TREE_VAR = "FACTORY_FINISH_CHECK_PASSED_TREE";
const FINISH_CHECK_PASSED_COMMAND_VAR = "FACTORY_FINISH_CHECK_PASSED_COMMAND";
const FINISH_CHECK_PASSED_AT_VAR = "FACTORY_FINISH_CHECK_PASSED_AT";
/** How many times one turn may be continued because the tests fail, before the turn ends with them failing. */
const MAX_FINISH_CHECK_CONTINUATIONS = 2;
/** Where the sandbox image installs the hook script, root-owned, out of the agent's reach. */
const FINISH_CHECK_HOOK_PATH = "/opt/factory/finish-check.mjs";
/**
 * Claude Code's managed settings on Linux. Hooks there can't be disabled by a
 * repo's own `.claude/settings.json` (not even with `disableAllHooks`), unlike
 * hooks in user-level settings, and the file is root-owned in the image.
 */
const FINISH_CHECK_SETTINGS_PATH = "/etc/claude-code/managed-settings.json";

/** What starts the hook's report line on its stderr. */
const FINISH_CHECK_REPORT_PREFIX = "FACTORY_FINISH_CHECK ";

/** The hook's entry in Claude Code's settings. Its own timeout outlasts the longest test time limit (15 minutes). */
const FINISH_CHECK_SETTINGS = `${JSON.stringify(
  { hooks: { Stop: [{ hooks: [{ type: "command", command: `node ${FINISH_CHECK_HOOK_PATH}`, timeout: 1200 }] }] } },
  null,
  2,
)}\n`;

const STAGE_NAMES = { diffCheck: "the Diff check", evidenceMap: "the evidence map check" };

/** "the Diff check", "the Diff check and the evidence map check": the checks that found something before the tests. */
function foundBeforeTestsText(stages) {
  return stages.map((stage) => STAGE_NAMES[stage]).join(" and ");
}

/** The finish check the hook reported on its stderr, if it reported one. */
function parseFinishCheckReport(stderr) {
  const line = stderr
    .split("\n")
    .reverse()
    .find((candidate) => candidate.startsWith(FINISH_CHECK_REPORT_PREFIX));
  if (line === undefined) return undefined;
  try {
    const check = JSON.parse(line.slice(FINISH_CHECK_REPORT_PREFIX.length)) ;
    return check.outcome === "passed" || check.outcome === "failed" ? check : undefined;
  } catch {
    return undefined;
  }
}
return { FINISH_CHECK_COMMAND_VAR, FINISH_CHECK_TIMEOUT_VAR, FINISH_CHECK_BASE_BRANCH_VAR, FINISH_CHECK_DIFF_RULES_VAR, FINISH_CHECK_CRITERIA_VAR, FINISH_CHECK_FAILED_FIRST_VAR, FINISH_CHECK_PASSED_TREE_VAR, FINISH_CHECK_PASSED_COMMAND_VAR, FINISH_CHECK_PASSED_AT_VAR, MAX_FINISH_CHECK_CONTINUATIONS, FINISH_CHECK_HOOK_PATH, FINISH_CHECK_SETTINGS_PATH, FINISH_CHECK_REPORT_PREFIX, FINISH_CHECK_SETTINGS, foundBeforeTestsText, parseFinishCheckReport };
})();

// --- pass-diff.ts ---
const module_pass_diff = (() => {
/**
 * How a pass's changes are read for the Diff check: by the agent runner on the
 * host after the Run, and by the finish-check hook in the sandbox before the
 * tests (finish-check-hook-script.ts bundles this), so both scan the same diff.
 */

/** A pass's branch and the branch it started from (the Integration Branch). `HEAD` names the branch the hook stops on. */

/**
 * The git arguments for a pass's diff, which the Diff check scans: its
 * branch's commits since it left `baseBranch` (three dots: what the base did
 * since isn't the pass's), renames detected, no context lines, paths as
 * they are, and no diff drivers or text filters a repo could configure.
 */
function passDiffArgs(work) {
  return ["-c", "core.quotePath=false", "diff", "-M", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", `${work.baseBranch}...${work.branch}`, "--"];
}

/** The git arguments for each of a pass's commits' own diffs, after a `commit <sha>` line each, where the Diff check looks for credentials. */
function passHistoryArgs(work) {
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
return { passDiffArgs, passHistoryArgs };
})();

// --- finish-check-stop-hook.ts ---
{
// The finish check's Stop hook. This file is the hook's source: finish-check-hook-script.ts bundles it, with the modules it imports, into the one
// plain-Node file the Base image installs (finish-check-hook.ts says where and why). Never imported by the factory.
const { spawn, spawnSync } = node_child_process;
const { createHash } = node_crypto;
const { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } = node_fs;
const { tmpdir } = node_os;
const { join, resolve } = node_path;
const { checkDiff } = module_diff_check_patterns;
const { diffCheckFailed, diffCheckText } = module_diff_check;
const { checkEvidenceMap } = module_evidence_map;
const { FINISH_CHECK_BASE_BRANCH_VAR, FINISH_CHECK_COMMAND_VAR, FINISH_CHECK_CRITERIA_VAR, FINISH_CHECK_DIFF_RULES_VAR, FINISH_CHECK_FAILED_FIRST_VAR, FINISH_CHECK_PASSED_AT_VAR, FINISH_CHECK_PASSED_COMMAND_VAR, FINISH_CHECK_PASSED_TREE_VAR, FINISH_CHECK_REPORT_PREFIX, FINISH_CHECK_TIMEOUT_VAR, foundBeforeTestsText, MAX_FINISH_CHECK_CONTINUATIONS } = module_finish_check_hook;
const { passDiffArgs, passHistoryArgs } = module_pass_diff;

/**
 * The hook reads Claude Code's Stop input on stdin. It acts only when the
 * agent ends with the completion signal. Then, in order:
 *
 * 1. The cheap checks, when the runner passed the Integration Branch and the
 *    Diff check's rules: the Diff check of the branch's commits since the
 *    Integration Branch, and the evidence map in the agent's final message
 *    against the Ticket's criteria count. A failing finding continues the
 *    turn with what was found, and the tests don't run.
 * 2. The tests, when the Run has a test command: passing tests let the turn
 *    end; failing tests (or tests past their time limit) continue it with the
 *    bounded tail of their output. Tests that already passed on the same tree
 *    (the worktree's tracked files and its untracked ones that aren't
 *    ignored, by its tree hash) with the same command don't run again: the
 *    hook reports the earlier pass. An earlier pass of the Ticket, in another
 *    sandbox, counts too: the runner passes the tree it reported (which the
 *    Foreman keeps) in the environment. After a failure, the Run Recipe's
 *    `## Test (failed first)` command, if it has one, runs first, and the
 *    full test command only once it passes.
 *
 * Every continuation counts against the same budget, at most
 * MAX_FINISH_CHECK_CONTINUATIONS per turn, counted from the first stop that
 * isn't already a continuation (`stop_hook_active`). Once it's spent, the
 * cheap checks no longer block (the Foreman makes them again after the Run,
 * and its result is the one that counts) and the tests run as before; a turn
 * that ends with them failing fails the Run in the runner.
 *
 * Anything the hook can't do (read git, parse the rules) lets that step pass:
 * the hook never blocks on its own trouble.
 */

const COMPLETE = "<promise>COMPLETE</promise>";
const TAIL_CHARS = 4000;
const STATE_DIR = process.env.FACTORY_FINISH_CHECK_STATE_DIR || join(tmpdir(), "factory-finish-check");

/** What Claude Code gives a Stop hook on stdin (the fields the hook reads). */

/** The turn's continuation count, kept in a file per session. */

/** What the cheap checks found that fails: which checks, and the text to hand the agent. */

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

/** When this stop's checks started, for the report's `durationMs`. */
let checksStarted;

function report(check) {
  const timed = checksStarted === undefined ? check : { ...check, durationMs: Date.now() - checksStarted };
  process.stderr.write(FINISH_CHECK_REPORT_PREFIX + JSON.stringify(timed) + "\n");
}

function block(reason) {
  process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
}

function plural(count, noun) {
  return count + " " + noun + (count === 1 ? "" : "s");
}

function duration(seconds) {
  return seconds % 60 === 0 ? plural(seconds / 60, "minute") : plural(seconds, "second");
}

/** The end of the output, from a line start, at most TAIL_CHARS long. */
function tail(output) {
  const trimmed = output.trimEnd();
  if (trimmed.length <= TAIL_CHARS) return trimmed;
  const end = trimmed.slice(-TAIL_CHARS);
  const newline = end.indexOf("\n");
  return newline === -1 ? end : end.slice(newline + 1);
}

/** The agent's final message: as the Stop input carries it, else the last assistant text in the session's transcript. */
function finalMessage(input) {
  if (typeof input.last_assistant_message === "string") return input.last_assistant_message;
  let transcript;
  try {
    transcript = readFileSync(input.transcript_path || "/dev/null", "utf8");
  } catch {
    return "";
  }
  for (const line of transcript.split("\n").reverse()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "assistant" || !Array.isArray(entry.message?.content)) continue;
    const texts = (entry.message.content ).filter((part) => part.type === "text" && typeof part.text === "string");
    if (texts.length > 0) return texts.map((part) => part.text).join("\n");
  }
  return "";
}

function countFile(session) {
  return join(STATE_DIR, String(session || "session").replace(/[^A-Za-z0-9_-]/g, "_") + ".json");
}

function readCount(file) {
  try {
    const count = JSON.parse(readFileSync(file, "utf8")).continuations;
    return typeof count === "number" ? count : 0;
  } catch {
    return 0;
  }
}

function writeCount(file, count) {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify({ continuations: count }));
    return true;
  } catch {
    return false;
  }
}

/** The turn this stop belongs to. A stop that isn't a continuation starts the turn's count again. */
function startTurn(input) {
  const file = countFile(input.session_id);
  const active = input.stop_hook_active === true;
  const count = active ? readCount(file) : 0;
  if (!active) writeCount(file, 0);
  return { file, active, count };
}

/**
 * The continuation this stop may take, counted, or undefined when the turn's
 * are spent. A continuation it can't count is never taken, so the hook can't loop.
 */
function takeContinuation(turn) {
  if (turn.count >= MAX_FINISH_CHECK_CONTINUATIONS) return undefined;
  const continuation = turn.count + 1;
  return writeCount(turn.file, continuation) || !turn.active ? continuation : undefined;
}

/** A git command's output in the repo, or undefined if git failed. */
function git(cwd, args, env) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...(env && { env }) });
  return result.status === 0 ? result.stdout : undefined;
}

/**
 * What the hook remembers about one test command in one worktree: the trees
 * it last passed on (before and after the run) and when, or that it last failed.
 */

/** The tests of one worktree with one test command: where their record is kept, and the record. */

/** The record of `command` in the worktree, or undefined when cwd isn't a git worktree. */
function tested(cwd, command) {
  const top = git(cwd, ["rev-parse", "--show-toplevel"])?.trim();
  if (!top) return undefined;
  const file = join(STATE_DIR, "tests-" + createHash("sha256").update(top + "\0" + command).digest("hex").slice(0, 32));
  let record = {};
  try {
    const read = JSON.parse(readFileSync(file + ".json", "utf8"));
    if (read !== null && typeof read === "object") record = read;
  } catch {}
  return { cwd: top, file, record };
}

function writeRecord(tests, record) {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(tests.file + ".json", JSON.stringify(record));
  } catch {}
}

/**
 * When the tests last passed on `tree` with `command`, if they did: in an
 * earlier pass of the Ticket, as the Foreman keeps it and the runner passes it
 * in the environment, else earlier in this sandbox, as its temp folder keeps it.
 */
function passedOn(tree, command, record) {
  if (process.env[FINISH_CHECK_PASSED_TREE_VAR] === tree && process.env[FINISH_CHECK_PASSED_COMMAND_VAR] === command) {
    return process.env[FINISH_CHECK_PASSED_AT_VAR] || new Date().toISOString();
  }
  const passed = record?.passed;
  return passed !== undefined && Array.isArray(passed.trees) && passed.trees.includes(tree) ? passed.at : undefined;
}

/**
 * The tree hash of the worktree as it is: its tracked files and its untracked
 * ones that aren't ignored. Made from a copy of the repo's index in the temp
 * folder (`git add -A`, then `git write-tree`), with the new objects kept
 * there too, so the repo itself is never written to. Undefined if git failed.
 */
function worktreeTree(tests) {
  const at = (path) => (path?.trim() ? resolve(tests.cwd, path.trim()) : undefined);
  const objects = at(git(tests.cwd, ["rev-parse", "--git-path", "objects"]));
  const index = at(git(tests.cwd, ["rev-parse", "--git-path", "index"]));
  if (objects === undefined || index === undefined) return undefined;
  const ownObjects = join(STATE_DIR, "objects");
  try {
    mkdirSync(ownObjects, { recursive: true });
    rmSync(tests.file + ".index", { force: true });
    // Starting from the repo's index keeps tracked files that are also ignored, and git's record of which files it need not hash again.
    try {
      copyFileSync(index, tests.file + ".index");
    } catch {}
  } catch {
    return undefined;
  }
  const env = { ...process.env, GIT_INDEX_FILE: tests.file + ".index", GIT_OBJECT_DIRECTORY: ownObjects, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
  if (git(tests.cwd, ["add", "-A"], env) === undefined) return undefined;
  return git(tests.cwd, ["write-tree"], env)?.trim() || undefined;
}

function diffRules() {
  try {
    const rules = JSON.parse(process.env[FINISH_CHECK_DIFF_RULES_VAR] || "");
    return rules !== null && typeof rules === "object" && Array.isArray(rules.markers) ? rules : undefined;
  } catch {
    return undefined;
  }
}

/** The Diff check of the branch's commits since the Integration Branch, as the runner makes it after the Run. */
async function diffCheckFound(cwd, baseBranch, rules) {
  const work = { branch: "HEAD", baseBranch };
  const diff = git(cwd, passDiffArgs(work));
  const history = git(cwd, passHistoryArgs(work));
  if (diff === undefined || history === undefined) return undefined;
  let result;
  try {
    result = await checkDiff(diff, rules, history);
  } catch {
    return undefined;
  }
  return diffCheckFailed(result) ? diffCheckText(result) : undefined;
}

/**
 * The evidence map's problems, checked as the Foreman checks it: against the
 * Ticket's criteria (by count) and the branch's commits since the Integration
 * Branch and the files they changed.
 */
function evidenceFound(cwd, baseBranch, criteria, message) {
  const listed = git(cwd, ["rev-list", baseBranch + "..HEAD"]);
  if (listed === undefined) return undefined;
  const commits = listed.split("\n").filter((sha) => sha !== "");
  const files = new Set();
  for (const sha of commits) {
    const names = git(cwd, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "--no-renames", sha]);
    if (names === undefined) return undefined;
    for (const path of names.split("\n")) if (path !== "") files.add(path);
  }
  const check = checkEvidenceMap(message, Array.from({ length: criteria }, () => ""), { changedFiles: [...files], commits });
  if (check.ok) return undefined;
  return ["Evidence map: it doesn't hold up.", "", ...check.problems.map((problem) => "- " + problem)].join("\n");
}

/** What the cheap checks found that fails, if anything. Without the Integration Branch and the rules, they aren't made. */
async function cheapChecks(cwd, message) {
  const baseBranch = process.env[FINISH_CHECK_BASE_BRANCH_VAR];
  const rules = diffRules();
  if (!baseBranch || rules === undefined) return undefined;
  const stages = [];
  const texts = [];
  const diff = await diffCheckFound(cwd, baseBranch, rules);
  if (diff !== undefined) {
    stages.push("diffCheck");
    texts.push(diff);
  }
  const criteria = Number(process.env[FINISH_CHECK_CRITERIA_VAR]) || 0;
  const evidence = criteria > 0 ? evidenceFound(cwd, baseBranch, criteria, message) : undefined;
  if (evidence !== undefined) {
    stages.push("evidenceMap");
    texts.push(evidence);
  }
  return stages.length === 0 ? undefined : { stages, text: texts.join("\n\n") };
}

/** Runs the command in its own process group, which is killed whole past the time limit. */
function runTests(command, cwd, timeoutSeconds) {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const keep = (chunk) => {
      output = (output + chunk).slice(-TAIL_CHARS * 4);
    };
    const child = spawn("sh", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      // Something that left the process group may hold the output open: don't wait for it.
      setTimeout(() => settle({ passed: false, timedOut, output }), 2000).unref();
    }, timeoutSeconds * 1000);
    child.on("error", (error) => settle({ passed: false, timedOut: false, output: String(error.message) }));
    child.on("close", (code) => settle({ passed: !timedOut && code === 0, timedOut, output }));
  });
}

/**
 * The tests this stop runs. After a failure, with a Run Recipe's `## Test
 * (failed first)` command, that runs first, and the full command only once
 * it passes; both within the one time limit. `ran`: the command whose result
 * this is.
 */
async function testsToRun(
  command,
  cwd,
  timeoutSeconds,
  failedBefore,
) {
  const failedFirstCommand = process.env[FINISH_CHECK_FAILED_FIRST_VAR];
  if (!failedBefore || !failedFirstCommand) return { ran: command, failedFirst: false, result: await runTests(command, cwd, timeoutSeconds) };
  const started = Date.now();
  const first = await runTests(failedFirstCommand, cwd, timeoutSeconds);
  if (!first.passed) return { ran: failedFirstCommand, failedFirst: true, result: first };
  const left = Math.max(1, timeoutSeconds - Math.floor((Date.now() - started) / 1000));
  return { ran: command, failedFirst: false, result: await runTests(command, cwd, left) };
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return;
  }
  if (input.hook_event_name !== "Stop") return;
  const command = process.env[FINISH_CHECK_COMMAND_VAR];
  if (!command && !process.env[FINISH_CHECK_BASE_BRANCH_VAR]) return;
  const message = finalMessage(input);
  if (!message.includes(COMPLETE)) return;
  const cwd = input.cwd || process.cwd();
  checksStarted = Date.now();
  const turn = startTurn(input);

  // 1. The cheap checks: a finding continues the turn, and the tests wait for the next stop.
  const found = await cheapChecks(cwd, message);
  const foundContinuation = found === undefined ? undefined : takeContinuation(turn);
  if (found !== undefined && foundContinuation !== undefined) {
    report({ outcome: "failed", ...(command ? { command } : {}), output: found.text, foundBeforeTests: found.stages, continuation: foundContinuation });
    block(
      [
        "Finish check: " +
          foundBeforeTestsText(found.stages) +
          " found problems before the tests, so you can't finish yet and the tests didn't run (continuation " +
          foundContinuation +
          " of " +
          MAX_FINISH_CHECK_CONTINUATIONS +
          ").",
        "Fix them, commit, and end with " + COMPLETE + " again. The Foreman makes the same checks after the Run, and sends the work back if they still fail.",
        "",
        found.text,
      ].join("\n"),
    );
    return;
  }
  if (!command) return;

  // 2. The tests, unless they already passed on this very tree.
  const tests = tested(cwd, command);
  const before = tests === undefined ? undefined : worktreeTree(tests);
  const unchangedSince = before === undefined ? undefined : passedOn(before, command, tests?.record);
  if (before !== undefined && unchangedSince !== undefined) {
    report({ outcome: "passed", command, tree: before, unchangedSince });
    return;
  }
  const timeoutSeconds = Number(process.env[FINISH_CHECK_TIMEOUT_VAR]) || 600;
  const { ran, failedFirst, result } = await testsToRun(command, cwd, timeoutSeconds, tests?.record.failed === true);
  if (result.passed) {
    // The tree as tested, and as the tests left it: what they write in the worktree (a cache, a report) changes no code.
    const after = tests === undefined ? undefined : worktreeTree(tests);
    const trees = [...new Set([before, after].filter((tree) => tree !== undefined))];
    if (tests !== undefined && trees.length > 0) writeRecord(tests, { passed: { trees, at: new Date().toISOString() } });
    report({ outcome: "passed", command, ...(before !== undefined && { tree: before }) });
    return;
  }
  if (tests !== undefined) writeRecord(tests, { failed: true });
  const output = tail(result.output);
  const failed = { outcome: "failed", command: ran, output, ...(result.timedOut && { timedOut: true, timeLimitSeconds: timeoutSeconds }) };
  const continuation = takeContinuation(turn);
  if (continuation === undefined) {
    report(failed);
    return;
  }
  report({ ...failed, continuation });
  const why = result.timedOut ? "ran past their time limit of " + duration(timeoutSeconds) + ", which counts as failing" : failedFirst ? "still fail" : "fail";
  block(
    [
      "Finish check: " +
        (failedFirst ? "the tests that failed before (" : "the repo's tests (") +
        JSON.stringify(ran) +
        ") " +
        why +
        ", so you can't finish yet (continuation " +
        continuation +
        " of " +
        MAX_FINISH_CHECK_CONTINUATIONS +
        ").",
      ...(failedFirst ? ["The full suite (" + JSON.stringify(command) + ") runs once they pass."] : []),
      "Fix what fails, commit, and end with " + COMPLETE + " again. If the tests still fail after this, the attempt fails as 'tests still failing'.",
      "",
      "The end of the test output:",
      "",
      output || "(no output)",
    ].join("\n"),
  );
}

main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write("finish check: " + (error && error.message ? error.message : String(error)) + "\n");
    process.exit(0);
  },
);
}
FINISH_CHECK_HOOK
COPY <<'FINISH_CHECK_SETTINGS' /etc/claude-code/managed-settings.json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /opt/factory/finish-check.mjs",
            "timeout": 1200
          }
        ]
      }
    ]
  }
}
FINISH_CHECK_SETTINGS

# --- Supply-chain guards (README "Supply-chain guards") ---
# The agent's global npm config: no version published under 3 days ago, and no dependency install
# scripts. A step below that needs one package's install script runs
# `npm rebuild --ignore-scripts=false <package>` after installing it.
RUN npm install -g npm@11.21.3
COPY <<'SANDBOX_NPMRC' /usr/local/etc/npmrc
# The Software Factory's npm defaults for agents. Installed by the sandbox image; don't edit.
# No version published under 3 days ago (npm 11.10+).
min-release-age=3
# No dependency install scripts. Run one package's with: npm rebuild --ignore-scripts=false <package>
ignore-scripts=true
SANDBOX_NPMRC
# --- End of supply-chain guards ---

# This repo's own toolchain (language runtimes, system packages) goes here.

# --- Sandbox hardening: keep this block after every root install ---
# tini runs as PID 1 and reaps the agent's orphaned processes, as `docker run --init` would (Sandcastle can't pass
# --init). util-linux's setpriv sets no_new_privs on every command the factory runs in the sandbox.
RUN apt-get update && apt-get install -y --no-install-recommends tini util-linux \
  && rm -rf /var/lib/apt/lists/*
# No setuid or setgid binaries: no Run needs one (the agent never uses su, sudo or newgrp, and Playwright starts
# Chromium without its setuid sandbox), and the build fails if one is left.
RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} + \
  && test -z "$(find / -xdev -perm /6000 -type f)"
# --- End of sandbox hardening ---

# Build-args for UID/GID alignment: sandcastle docker build-image
# defaults these to the host user's UID/GID so image-built files
# and bind-mounted files share an owner without runtime chown.
ARG AGENT_UID=1000
ARG AGENT_GID=1000

# Rename the base image's "node" user to "agent" and align UID/GID.
RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node
USER ${AGENT_UID}:${AGENT_GID}

# Install Claude Code CLI
RUN curl -fsSL https://claude.ai/install.sh | bash

# Add Claude to PATH
ENV PATH="/home/agent/.local/bin:$PATH"

# Matt Pocock's skills: every factory Run starts with a /mattpocock-skills:<skill> prompt.
# Installed for the agent user, so Claude Code loads the plugin in every session.
RUN claude plugin marketplace add mattpocock/skills \
  && claude plugin install mattpocock-skills@mattpocock

# The commands the factory starts in every sandbox, where PATH finds them and their SHA-256, recorded as root after
# the last install. The factory's last stage checks every repo's image against this record (ADR-0018), so a repo's
# .sandcastle/Dockerfile can't replace one or put another first on PATH.
USER root
RUN for name in claude node setpriv tini; do \
    path="$(command -v "$name")" || { echo "$name is not on PATH" >&2; exit 1; }; \
    echo "$name $path $(sha256sum < "$path" | cut -d ' ' -f 1)"; \
  done > /opt/factory/commands
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

# In worktree sandbox mode, Sandcastle bind-mounts the git worktree at the sandbox repo dir
# and overrides the working directory to it at container start. tini is PID 1 (see "Sandbox hardening").
ENTRYPOINT ["/usr/bin/tini", "--", "sleep", "infinity"]

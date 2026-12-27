import { BRAIN_PATHS, isLocalRepo, testCommand, type BrainStore, type FinishCheckRequest } from "@software-factory/foreman";

/** Where the Benchmark's tasks are in the Brain, one page each: `benchmark/tasks/<id>.md`. No agent can find or read them. */
export const TASKS_FOLDER = `${BRAIN_PATHS.benchmark}/tasks`;

/** Files by repo-relative path, with their text. */
export type TaskFiles = Readonly<Record<string, string>>;

/** One task of a Benchmark: a past change to a Target Repo, started from the commit before it. */
export interface BenchmarkTask {
  /** Its page's file name without `.md`. */
  readonly id: string;
  /** The repo the change was made in: `owner/name`, or a Local repo's `local/<path>`. */
  readonly targetRepo: string;
  /** The commit every side starts from, in full. */
  readonly startingCommit: string;
  /** The commit that made the change, in full. No side's copy holds it. */
  readonly realChange: string;
  /** What each side is asked for, word for word. */
  readonly request: string;
  /** Code copies these in once a side has finished, then runs the command. */
  readonly hiddenTests: { readonly command: FinishCheckRequest; readonly files: TaskFiles };
  /** What every side gets on top of the starting commit: the Run Recipe, the agent docs, the sandbox Dockerfile. */
  readonly addedFiles: TaskFiles;
}

/** A task read from its page, or everything wrong with the page, each naming its field. */
export type TaskRead = { readonly ok: true; readonly task: BenchmarkTask } | { readonly ok: false; readonly id: string; readonly problems: readonly string[] };

/** The ids of the tasks in the Brain, sorted. */
export async function taskIds(brain: Pick<BrainStore, "list">): Promise<readonly string[]> {
  return (await brain.list(TASKS_FOLDER)).map((path) => path.slice(TASKS_FOLDER.length + 1, -".md".length));
}

const TASK_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const REPO = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;
const LOCAL_REPO = /^local(?:\/[\w-][\w.-]*)+$/;
const COMMIT = /^[0-9a-f]{40}$/i;

const FIELDS = ["Target Repo", "Starting commit", "Real change"] as const;
const SECTIONS = ["Request", "Hidden tests", "Added files"] as const;
type Field = (typeof FIELDS)[number];
type Section = (typeof SECTIONS)[number];

/** Reads a task's page (docs/reference.md "Writing a Benchmark task" has the format). */
export function readTask(id: string, page: string): TaskRead {
  const problems: string[] = [];
  if (!TASK_ID.test(id)) problems.push(`Its file name (${id}.md) must be lower-case letters, digits and dashes, 60 at most, directly in ${TASKS_FOLDER}/.`);

  const { head, sections } = split(page, problems);
  const fields = readFields(head, problems);
  const targetRepo = fields["Target Repo"];
  if (targetRepo !== undefined && !(isLocalRepo(targetRepo) ? LOCAL_REPO : REPO).test(targetRepo)) {
    problems.push(`Target Repo must look like owner/name (or local/<path>), not ${JSON.stringify(targetRepo)}.`);
  }
  for (const field of ["Starting commit", "Real change"] as const) {
    const sha = fields[field];
    if (sha !== undefined && !COMMIT.test(sha)) problems.push(`${field} must be a commit's full 40-character SHA, not ${JSON.stringify(sha)}.`);
  }
  const startingCommit = fields["Starting commit"]?.toLowerCase();
  const realChange = fields["Real change"]?.toLowerCase();
  if (startingCommit !== undefined && startingCommit === realChange) problems.push("Real change is the same commit as the starting one.");

  const requestLines = sections.get("Request");
  const request = requestLines === undefined ? undefined : requestText(requestLines);
  if (request === undefined) problems.push("Request is missing: add a `## Request` section.");
  else if (request === "") problems.push("Request is empty.");
  else if (request.startsWith("/")) problems.push("Request starts with a slash, which Claude Code would take for a command: put a word before it.");

  const hidden = sections.get("Hidden tests");
  let command: FinishCheckRequest | undefined;
  let hiddenFiles: Record<string, string> = {};
  if (hidden === undefined) problems.push("Hidden tests is missing: add a `## Hidden tests` section.");
  else {
    const parts = subsections(hidden);
    const at = parts.findIndex((part) => part.name.toLowerCase() === "command");
    const [commandPart] = at === -1 ? [] : parts.splice(at, 1);
    command = commandPart === undefined ? undefined : commandOf(commandPart.lines);
    if (command === undefined) problems.push("Hidden tests has no Command: add a `### Command` with the command that runs them in one fenced block.");
    hiddenFiles = readFiles("Hidden tests", parts, problems);
    if (parts.length === 0) problems.push("Hidden tests has no test file: add a heading with each one's path, and its text in a fenced block.");
  }

  const added = subsections(sections.get("Added files") ?? []);
  const addedFiles = readFiles("Added files", added, problems);
  const hiddenPaths = new Set(Object.keys(hiddenFiles).map((path) => path.toLowerCase()));
  for (const path of Object.keys(addedFiles)) {
    if (hiddenPaths.has(path.toLowerCase())) problems.push(`Added files has ${path}, which is a hidden test too: every side would see it.`);
  }

  if (problems.length > 0) return { ok: false, id, problems };
  return {
    ok: true,
    task: {
      id,
      targetRepo: targetRepo!,
      startingCommit: startingCommit!,
      realChange: realChange!,
      request: request!,
      hiddenTests: { command: command!, files: hiddenFiles },
      addedFiles,
    },
  };
}

/** A line of the page, and whether it is outside every fenced block (`text`), a fence, or inside a block (`code`). */
interface Line {
  readonly text: string;
  readonly kind: "text" | "open" | "code" | "close";
}

/** The page's lines. As in CommonMark, a block ends only at a bare fence at least as long as the one that opened it, so a longer fence can hold a file with fences of its own. */
function linesOf(page: string): Line[] {
  let fence: string | undefined;
  return page.split(/\r?\n/).map((text): Line => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    if (fence === undefined) {
      if (mark === null || (mark[1]!.startsWith("`") && mark[2]!.includes("`"))) return { text, kind: "text" };
      fence = mark[1]!;
      return { text, kind: "open" };
    }
    if (mark !== null && mark[2]!.trim() === "" && mark[1]!.startsWith(fence)) {
      fence = undefined;
      return { text, kind: "close" };
    }
    return { text, kind: "code" };
  });
}

/** The lines before the first `##` heading, and each known section's. A heading it doesn't know is a problem: a request with headings would otherwise lose its end. */
function split(page: string, problems: string[]): { head: readonly Line[]; sections: ReadonlyMap<Section, readonly Line[]> } {
  const head: Line[] = [];
  const sections = new Map<Section, Line[]>();
  let current = head;
  for (const line of linesOf(page)) {
    const heading = line.kind === "text" ? /^##\s+(.+?)\s*$/.exec(line.text)?.[1] : undefined;
    if (heading === undefined) {
      current.push(line);
      continue;
    }
    const name = SECTIONS.find((section) => section.toLowerCase() === heading.toLowerCase());
    current = [];
    if (name === undefined) {
      problems.push(`There is no section called ${JSON.stringify(heading)}: a task has ${SECTIONS.join(", ")}. Put a request with headings of its own in a fenced block.`);
    } else if (sections.has(name)) problems.push(`${name} is there twice.`);
    else sections.set(name, current);
  }
  return { head, sections };
}

/** The page's `- <field>: <value>` lines. */
function readFields(head: readonly Line[], problems: string[]): Partial<Record<Field, string>> {
  const found: Partial<Record<Field, string>> = {};
  for (const field of FIELDS) {
    const values = head.flatMap((line) => {
      const match = line.kind === "text" ? /^\s*[-*+]\s+([^:]+):(.*)$/.exec(line.text) : null;
      const value = match?.[1]!.trim().toLowerCase() === field.toLowerCase() ? match[2]!.trim().replace(/^`(.*)`$/, "$1").trim() : "";
      return value === "" ? [] : [value];
    });
    if (values.length === 0) problems.push(`${field} is missing: add a line \`- ${field}: …\` above the first section.`);
    else if (values.length > 1) problems.push(`${field} is there twice.`);
    else found[field] = values[0]!;
  }
  return found;
}

/** The request: the section's text, or its one fenced block's when it has nothing else. */
function requestText(lines: readonly Line[]): string {
  const outside = lines.filter((line) => line.kind === "text" && line.text.trim() !== "");
  const block = outside.length === 0 ? onlyBlock(lines) : undefined;
  return (block?.ok === true ? block.text : lines.map((line) => line.text).join("\n")).trim();
}

/** A section's `###` parts, by heading, a path without its backticks. */
function subsections(lines: readonly Line[]): { name: string; lines: Line[] }[] {
  const parts: { name: string; lines: Line[] }[] = [];
  for (const line of lines) {
    const heading = line.kind === "text" ? /^###\s+(.+?)\s*$/.exec(line.text)?.[1] : undefined;
    if (heading !== undefined) parts.push({ name: heading.replace(/^`(.*)`$/, "$1"), lines: [] });
    else parts.at(-1)?.lines.push(line);
  }
  return parts;
}

/** The text of the one fenced block among `lines`, or what is wrong with them. */
function onlyBlock(lines: readonly Line[]): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly problem: string } {
  const opened = lines.filter((line) => line.kind === "open").length;
  if (opened === 0) return { ok: false, problem: "has no fenced block with its text" };
  if (opened > 1) return { ok: false, problem: "has more than one fenced block: when its text has fences of its own, open and close it with a longer one" };
  if (!lines.some((line) => line.kind === "close")) return { ok: false, problem: "has a fenced block that is never closed" };
  return { ok: true, text: lines.flatMap((line) => (line.kind === "code" ? [`${line.text}\n`] : [])).join("") };
}

/** The hidden tests' command with its "Time limit: N minutes", read as a Run Recipe's Test section is. */
function commandOf(lines: readonly Line[]): FinishCheckRequest | undefined {
  if (!onlyBlock(lines).ok) return undefined;
  return testCommand(`## Test\n\n${lines.map((line) => line.text).join("\n")}`);
}

function readFiles(section: Section, parts: readonly { readonly name: string; readonly lines: readonly Line[] }[], problems: string[]): Record<string, string> {
  const files: Record<string, string> = {};
  const seen = new Set<string>();
  for (const { name: path, lines } of parts) {
    const block = onlyBlock(lines);
    if (!isRepoPath(path)) problems.push(`${section} has ${JSON.stringify(path)}, which isn't a file's path in the repo.`);
    else if (seen.has(path.toLowerCase())) problems.push(`${section} has ${path} twice.`);
    else if (!block.ok) problems.push(`${section}: ${path} ${block.problem}.`);
    else files[path] = block.text;
    seen.add(path.toLowerCase());
  }
  return files;
}

/** Whether git could keep a file at `path`: relative, inside the repo, and never in a `.git` folder. */
function isRepoPath(path: string): boolean {
  return !/[\\\p{Cc}]/u.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

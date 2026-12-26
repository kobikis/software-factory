import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readTask, type TaskRead } from "./index.ts";

const START = "a".repeat(40);
const REAL = "b".repeat(40);

/** A whole task page, with each part as a test changes it. */
function page(parts: { fields?: string; request?: string; hidden?: string; added?: string; more?: string } = {}): string {
  return [
    "# Add a greeting",
    parts.fields ?? `- Target Repo: \`acme/example-app\`\n- Starting commit: \`${START}\`\n- Real change: \`${REAL}\``,
    `## Request\n\n${parts.request ?? "Greet visitors by name.\n\n- Fall back to \"Hello\"."}`,
    `## Hidden tests\n\n${parts.hidden ?? HIDDEN}`,
    ...(parts.added === undefined ? [] : [`## Added files\n\n${parts.added}`]),
    ...(parts.more === undefined ? [] : [parts.more]),
    "",
  ].join("\n\n");
}

const HIDDEN = ["### Command", "", "```sh", "npm ci && sh hidden/greeting.sh", "```", "", "Time limit: 3 minutes", "", "### `hidden/greeting.sh`", "", "```sh", "grep -q Ada out.txt", "", "exit 0", "```"].join("\n");

function problems(read: TaskRead): readonly string[] {
  if (read.ok) throw new Error("The task was accepted");
  return read.problems;
}

describe("a Benchmark task's page", () => {
  it("gives the repo, the two commits, the request, the hidden tests with their command, and the files to add", () => {
    const added = ["### `docs/agents/run-recipe.md`", "", "````md", "## Test", "", "```sh", "npm test", "```", "````", "", "### `.sandcastle/Dockerfile`", "", "```dockerfile", "ARG FACTORY_BASE_IMAGE", "FROM ${FACTORY_BASE_IMAGE}", "```"].join("\n");

    expect(readTask("add-greeting", page({ added }))).toEqual({
      ok: true,
      task: {
        id: "add-greeting",
        targetRepo: "acme/example-app",
        startingCommit: START,
        realChange: REAL,
        request: 'Greet visitors by name.\n\n- Fall back to "Hello".',
        hiddenTests: {
          command: { command: "npm ci && sh hidden/greeting.sh", timeoutSeconds: 180 },
          files: { "hidden/greeting.sh": "grep -q Ada out.txt\n\nexit 0\n" },
        },
        addedFiles: {
          "docs/agents/run-recipe.md": "## Test\n\n```sh\nnpm test\n```\n",
          ".sandcastle/Dockerfile": "ARG FACTORY_BASE_IMAGE\nFROM ${FACTORY_BASE_IMAGE}\n",
        },
      },
    });
  });

  it("is as the reference docs show it", () => {
    const docs = readFileSync(new URL("../../../docs/reference.md", import.meta.url), "utf8");
    const example = /^`{5}md\n(.*?)\n`{5}$/ms.exec(docs)![1]!;

    expect(readTask("greet-by-name", example)).toMatchObject({
      ok: true,
      task: { targetRepo: "acme/example-app", hiddenTests: { command: { timeoutSeconds: 300 }, files: { "hidden/greeting.test.ts": "// The whole test file.\n" } }, addedFiles: { "docs/agents/run-recipe.md": "## Boot\n…\n" } },
    });
  });

  it("takes a request with headings of its own from a fenced block", () => {
    const read = readTask("t", page({ request: "```md\n## Goal\n\nGreet visitors.\n```" }));

    expect(read).toMatchObject({ ok: true, task: { request: "## Goal\n\nGreet visitors." } });
  });

  it.each([
    ["Target Repo", { fields: `- Starting commit: ${START}\n- Real change: ${REAL}` }, /Target Repo.*missing/],
    ["Target Repo", { fields: `- Target Repo: example-app\n- Starting commit: ${START}\n- Real change: ${REAL}` }, /Target Repo.*owner\/name/],
    ["Target Repo", { fields: `- Target Repo: ../x\n- Starting commit: ${START}\n- Real change: ${REAL}` }, /Target Repo.*owner\/name/],
    ["Starting commit", { fields: `- Target Repo: a/b\n- Real change: ${REAL}` }, /Starting commit.*missing/],
    ["Starting commit", { fields: `- Target Repo: a/b\n- Starting commit: main\n- Real change: ${REAL}` }, /Starting commit.*40/],
    ["Real change", { fields: `- Target Repo: a/b\n- Starting commit: ${START}` }, /Real change.*missing/],
    ["Real change", { fields: `- Target Repo: a/b\n- Starting commit: ${START}\n- Real change: ${REAL.slice(0, 7)}` }, /Real change.*40/],
    ["Real change", { fields: `- Target Repo: a/b\n- Starting commit: ${START}\n- Real change: ${START}` }, /Real change.*same commit/],
    ["Real change", { fields: `- Target Repo: a/b\n- Starting commit: ${START}\n- Real change: ${REAL}\n- Real change: ${REAL}` }, /Real change.*twice/],
    ["Request", { request: "" }, /Request.*empty/],
    ["Request", { request: "/settings should greet" }, /Request starts with a slash/],
    ["Hidden tests", { hidden: "### `a.sh`\n\n```sh\ntrue\n```" }, /Hidden tests.*Command/],
    ["Hidden tests", { hidden: "### Command\n\n```sh\ntrue\n```" }, /Hidden tests.*no test file/],
    ["Hidden tests", { hidden: "### Command\n\n```sh\ntrue\n```\n\n### `a.sh`\n\nTo do." }, /Hidden tests.*a\.sh.*fenced block/],
    ["Hidden tests", { hidden: "### Command\n\n```sh\ntrue\n```\n\n### `a.sh`\n\n```sh\ntrue" }, /Hidden tests.*a\.sh.*never closed/],
    ["Hidden tests", { hidden: "### Command\n\n```sh\ntrue\n```\n\n### `a.md`\n\n```md\na\n```\n\n```\nb\n```" }, /Hidden tests.*a\.md.*more than one fenced block/],
    ["Added files", { added: "### `../outside.md`\n\n```\nx\n```" }, /Added files.*\.\.\/outside\.md/],
    ["Added files", { added: "### `/etc/hosts`\n\n```\nx\n```" }, /Added files.*\/etc\/hosts/],
    ["Added files", { added: "### `docs/.GIT/config`\n\n```\nx\n```" }, /Added files.*docs\/\.GIT\/config/],
    ["Added files", { added: "### `a.md`\n\n```\nx\n```\n\n### `A.md`\n\n```\nx\n```" }, /Added files.*A\.md.*twice/],
    ["Added files", { added: "### `hidden/greeting.sh`\n\n```\nx\n```" }, /Added files.*hidden\/greeting\.sh.*hidden test/],
  ])("without a good %s is refused, naming the field (%#)", (field, parts, message) => {
    const found = problems(readTask("t", page(parts)));

    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(message);
    expect(found[0]).toContain(field);
  });

  it("without a section, or with one it doesn't know or has twice, is refused, naming each", () => {
    expect(problems(readTask("t", "# Nothing\n"))).toEqual([
      expect.stringMatching(/^Target Repo.*missing/),
      expect.stringMatching(/^Starting commit.*missing/),
      expect.stringMatching(/^Real change.*missing/),
      expect.stringMatching(/^Request.*missing/),
      expect.stringMatching(/^Hidden tests.*missing/),
    ]);
    expect(problems(readTask("t", page({ more: "## Notes\n\nHm." })))).toEqual([expect.stringMatching(/Notes/)]);
    expect(problems(readTask("t", page({ more: "## Request\n\nAnother." })))).toEqual([expect.stringMatching(/Request.*twice/)]);
  });

  it("is refused when its name can't name a folder", () => {
    for (const id of ["Add-Greeting", "more/add", "_x", "a.b", "x".repeat(61)]) expect(problems(readTask(id, page()))[0]).toMatch(/file name/);
  });
});

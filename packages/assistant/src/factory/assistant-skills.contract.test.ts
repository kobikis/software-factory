import type { AssistantReport, AssistantTaskSkill } from "@software-factory/foreman";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ASSISTANT_IMAGE, assistantContainerSpec, DockerAssistantContainers, dockerRunArgs } from "./assistant-container.ts";
import { assistantContainerEnv, ProcessAssistant } from "./process-assistant.ts";

/**
 * Opt-in, never in the default tests: one real Skill loaded by the real
 * Assistant (Claude on the Agent SDK) in its real container, on Docker
 * Desktop for Mac (#131). It needs Docker running, the image built and the
 * Assistant's own Claude credential, which its gateway holds; it spends real
 * tokens (one small Task, a $0.50 budget):
 *
 *   make assistant-image
 *   SF_ASSISTANT_DOCKER_CONTRACT=1 SF_ASSISTANT_CONTRACT=1 ASSISTANT_ANTHROPIC_API_KEY=… \
 *     npx vitest run packages/assistant/src/factory/assistant-skills.contract.test.ts
 *
 * The Skill's answer is in a reference file, under a word made up per run,
 * so only a Task that loaded the Skill and read its reference can give it.
 * A probe container from the same spec then tries to write into the Skills
 * folder, which is mounted read-only.
 */
const contract = process.env.SF_ASSISTANT_DOCKER_CONTRACT === "1" && process.env.SF_ASSISTANT_CONTRACT === "1";

/** What the probe tries from inside the container: writing into the Skills folder. It prints one JSON line. */
const PROBE = `
const { writeFileSync } = require("node:fs");
const [skillsDir] = process.argv.slice(1);
let skillsWrite;
try { writeFileSync(require("node:path").join(skillsDir, "written-by-probe"), "x"); skillsWrite = "written"; } catch (error) { skillsWrite = { error: error.code }; }
process.stdout.write(JSON.stringify({ skillsWrite }) + "\\n");
`;

if (!contract) {
  describe.skip("one real Skill in the Assistant's real container (set SF_ASSISTANT_DOCKER_CONTRACT=1 and SF_ASSISTANT_CONTRACT=1, with Docker running, the image built and the Assistant's Claude credential)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  contractTests();
}

function contractTests(): void {
  describe("one real Skill in the Assistant's real container", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-skills-contract-")));
    const dataDir = join(root, "assistant");
    const skillsDir = join(root, "assistant-skills");
    const word = `skillword-${randomUUID().slice(0, 8)}`;
    // Names of its own, never the live Assistant's, which must survive this test.
    const containers = new DockerAssistantContainers({ nameSuffix: `-skills-contract-${randomUUID().slice(0, 8)}` });
    const { names } = containers;
    const probeName = `${names.container}-probe`;
    const credential = process.env.ASSISTANT_ANTHROPIC_API_KEY
      ? { ASSISTANT_ANTHROPIC_API_KEY: process.env.ASSISTANT_ANTHROPIC_API_KEY }
      : { ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN: process.env.ASSISTANT_CLAUDE_CODE_OAUTH_TOKEN ?? "" };
    const assistant = new ProcessAssistant({
      dataDir,
      skillsDir,
      forbiddenDirs: [],
      env: {
        PATH: process.env.PATH ?? "",
        ASSISTANT_ISOLATION: "docker",
        ASSISTANT_RUNTIME: "agent-sdk",
        ASSISTANT_TASK_BUDGET_USD: "0.5",
        ...(process.env.ASSISTANT_MODEL !== undefined && { ASSISTANT_MODEL: process.env.ASSISTANT_MODEL }),
        ...credential,
      },
      containers,
    });
    const text = (value: string) => new TextEncoder().encode(value);
    const skill: AssistantTaskSkill = {
      name: "contract-word",
      version: "c0ffee0000000000000000000000000000000000",
      files: [
        {
          path: "SKILL.md",
          bytes: text(
            [
              "---",
              "name: contract-word",
              "description: Gives the contract word. Use when the owner asks for the contract word.",
              "---",
              "",
              "# Contract word",
              "",
              "The contract word is in reference/word.md, beside this file. Read it and answer with the word exactly, and nothing else.",
              "",
            ].join("\n"),
          ),
        },
        { path: "reference/word.md", bytes: text(`${word}\n`) },
      ],
    };

    afterAll(() => {
      assistant.stop();
      spawnSync("docker", ["rm", "-f", probeName, names.container, names.relay]);
      spawnSync("docker", ["network", "rm", names.network, names.egressNetwork]);
    });

    it("loads the Skill in plain words and reads its reference file", async () => {
      const reports: AssistantReport[] = [];
      await assistant.startTask(
        { taskId: "skills-contract", text: "Use the contract-word skill: what is the contract word?", skills: [skill] },
        async (report) => void reports.push(report),
      );

      await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ taskId: "skills-contract", type: expect.stringMatching(/Answered|Failed/) }), {
        timeout: 240_000,
        interval: 1_000,
      });
      expect(reports.at(-1)).toMatchObject({ type: "Answered" });
      expect((reports.at(-1) as { result: string }).result).toContain(word);
      expect(assistant.isolation()).toEqual({ mode: "docker" });
    }, 300_000);

    it("can't write into its Skills folder, which is mounted read-only", () => {
      const spec = assistantContainerSpec({ dataDir, skillsDir, env: assistantContainerEnv({}, dataDir), user: containers.user, image: ASSISTANT_IMAGE, names });
      // The folder itself, which the owner's uid could write but for the read-only mount (each set of Skills in it is read-only too).
      const probe = { ...spec, name: probeName, cmd: ["node", "-e", PROBE, skillsDir] };

      const run = spawnSync("docker", dockerRunArgs(probe), { encoding: "utf8", input: "", timeout: 90_000 });
      const result = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as { skillsWrite: unknown };

      expect(result.skillsWrite).toEqual({ error: "EROFS" });
    }, 120_000);
  });
}

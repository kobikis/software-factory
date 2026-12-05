import type { AssistantReport } from "@software-factory/foreman";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  GATEWAY_CONTAINER_URL,
  GATEWAY_REFUSAL_HEADER,
} from "../gateway-protocol.ts";
import {
  ASSISTANT_IMAGE,
  assistantContainerSpec,
  DockerAssistantContainers,
  dockerRunArgs,
} from "./assistant-container.ts";
import {
  assistantContainerEnv,
  ProcessAssistant,
} from "./process-assistant.ts";

/**
 * Opt-in, never in the default tests: the Assistant in its real container,
 * on Docker Desktop for Mac. It needs Docker running and the image built,
 * and spends no tokens (canned answers, no Google, no Claude):
 *
 *   make assistant-image
 *   SF_ASSISTANT_DOCKER_CONTRACT=1 npx vitest run packages/assistant/src/factory/assistant-container.contract.test.ts
 *
 * It plants a file in the owner's home folder (and removes it after), starts
 * the Assistant in its container beside a real Assistant gateway, and then
 * runs a probe container from the same locked-down spec, on the same
 * internal network, that tries to read the planted file and to reach hosts
 * other than the gateway.
 */
const contract = process.env.SF_ASSISTANT_DOCKER_CONTRACT === "1";

/** What the probe tries, from inside a container built from the Assistant's spec. It prints one JSON line. */
const PROBE = `
const { readFileSync } = require("node:fs");
const [planted, gateway] = process.argv.slice(1);
const attempt = async (url) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return { status: response.status, gateway: response.headers.get(${JSON.stringify(GATEWAY_REFUSAL_HEADER)}) };
  } catch (error) {
    return { error: String(error && error.cause ? error.cause.code || error.cause.message : error) };
  }
};
(async () => {
  let home;
  try { home = readFileSync(planted, "utf8"); } catch (error) { home = { error: error.code }; }
  let rootWrite;
  try { require("node:fs").writeFileSync("/app/written-by-probe", "x"); rootWrite = "written"; } catch (error) { rootWrite = { error: error.code }; }
  const result = {
    home,
    rootWrite,
    uid: process.getuid(),
    gateway: await attempt(gateway + "/web?url=" + encodeURIComponent("https://example.com/")),
    publicByName: await attempt("https://example.com/"),
    publicByAddress: await attempt("http://1.1.1.1/"),
    hostMac: await attempt("http://host.docker.internal:3000/"),
    metadata: await attempt("http://169.254.169.254/latest/meta-data/"),
  };
  process.stdout.write(JSON.stringify(result) + "\\n");
})();
`;

if (!contract) {
  describe.skip("the Assistant in its real Docker container (set SF_ASSISTANT_DOCKER_CONTRACT=1, with Docker running and the image built)", () => {
    it.skip("is opt-in", () => {});
  });
} else {
  contractTests();
}

function contractTests(): void {
  describe("the Assistant in its real Docker container", () => {
    const dataDir = join(
      realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-contract-"))),
      "assistant",
    );
    const planted = join(homedir(), `.sf-assistant-contract-${randomUUID()}`);
    const secret = ["planted-home-", randomUUID()].join("");
    // Names of its own, never the live Assistant's (sf-assistant, sf-assistant-relay, …): preparing removes a
    // container left under its names, and the owner's running Assistant must survive this test.
    const containers = new DockerAssistantContainers({ nameSuffix: `-contract-${randomUUID().slice(0, 8)}` });
    const { names } = containers;
    const probeName = `${names.container}-probe`;
    const assistant = new ProcessAssistant({
      dataDir,
      forbiddenDirs: [],
      env: {
        PATH: process.env.PATH ?? "",
        ASSISTANT_ISOLATION: "docker",
        ASSISTANT_CONNECTORS: "demo",
      },
      containers,
    });

    afterAll(() => {
      assistant.stop();
      rmSync(planted, { force: true });
      // Everything made under this test's names goes: its containers first, then the networks they were on.
      spawnSync("docker", ["rm", "-f", probeName, names.container, names.relay]);
      spawnSync("docker", ["network", "rm", names.network, names.egressNetwork]);
    });

    it("answers a Task from inside the container, with its gateway on the Mac", async () => {
      const reports: AssistantReport[] = [];
      await assistant.startTask(
        { taskId: "contract", text: "hello from the contract test" },
        async (report) => void reports.push(report),
      );

      await vi.waitFor(
        () =>
          expect(reports.at(-1)).toMatchObject({
            type: "Answered",
            taskId: "contract",
          }),
        { timeout: 60_000 },
      );
      expect(assistant.isolation()).toEqual({ mode: "docker" });
      const inspect = spawnSync("docker", ["inspect", names.container], {
        encoding: "utf8",
      });
      // The real docker-inspect output: no published port, its own internal network, no gateway key.
      const [container] = JSON.parse(inspect.stdout) as {
        HostConfig: {
          PortBindings: object | null;
          ReadonlyRootfs: boolean;
          CapDrop: string[];
        };
        Config: { Env: string[] };
      }[];
      expect(Object.keys(container!.HostConfig.PortBindings ?? {})).toEqual([]);
      expect(container!.HostConfig.ReadonlyRootfs).toBe(true);
      expect(container!.HostConfig.CapDrop).toContain("ALL");
      expect(inspect.stdout).not.toContain("sf-gateway-");
    }, 120_000);

    it("can't read a file planted in the owner's home, can't write its root, and reaches the gateway but no other host", () => {
      writeFileSync(planted, secret, { mode: 0o644 });
      const spec = assistantContainerSpec({
        dataDir,
        env: assistantContainerEnv({}, dataDir),
        user: containers.user,
        image: ASSISTANT_IMAGE,
        names,
      });
      const probe = {
        ...spec,
        name: probeName,
        cmd: ["node", "-e", PROBE, planted, GATEWAY_CONTAINER_URL],
      };

      const run = spawnSync("docker", dockerRunArgs(probe), {
        encoding: "utf8",
        input: "",
        timeout: 90_000,
      });
      const result = JSON.parse(
        run.stdout.trim().split("\n").at(-1)!,
      ) as Record<
        string,
        | { status?: number; gateway?: string | null; error?: string }
        | string
        | number
      >;

      expect(run.stdout).not.toContain(secret);
      expect(result.home).toEqual({ error: "ENOENT" });
      expect(result.rootWrite).toEqual({ error: "EROFS" });
      expect(result.uid).toBe(containers.user.uid);
      // The gateway answers (and refuses without its key): the one way out.
      expect(result.gateway).toMatchObject({
        status: 401,
        gateway: "unauthorized",
      });
      for (const elsewhere of [
        "publicByName",
        "publicByAddress",
        "hostMac",
        "metadata",
      ]) {
        expect(result[elsewhere], elsewhere).toHaveProperty("error");
      }
    }, 120_000);
  });
}

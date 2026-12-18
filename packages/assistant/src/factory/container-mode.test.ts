import type { AssistantHeartbeatReport, AssistantReport } from "@software-factory/foreman";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASSISTANT_IMAGE, ASSISTANT_NETWORK, assistantContainerNames } from "./assistant-container.ts";
import { FakeAssistantContainers } from "./fake-containers.ts";
import { assistantIsolationFromEnv, ProcessAssistant } from "./process-assistant.ts";

const started: ProcessAssistant[] = [];
afterEach(() => {
  for (const assistant of started.splice(0)) assistant.stop();
});

function dataDir(): string {
  return join(realpathSync(mkdtempSync(join(tmpdir(), "sf-assistant-container-"))), "assistant");
}

function inContainer(env: Record<string, string> | (() => Record<string, string>), containers = new FakeAssistantContainers()) {
  const dir = dataDir();
  const instance = new ProcessAssistant({
    dataDir: dir,
    forbiddenDirs: [],
    env: typeof env === "function" ? env : { PATH: process.env.PATH ?? "", ASSISTANT_ISOLATION: "docker", ...env },
    containers,
  });
  started.push(instance);
  return { instance, containers, dataDir: dir };
}

function collect() {
  const reports: AssistantReport[] = [];
  return { reports, onReport: async (report: AssistantReport) => void reports.push(report) };
}

/** Planted credentials, built at run time so none is ever in the source. */
const PLANTED = {
  ASSISTANT_GOOGLE_CLIENT_ID: ["planted-client-", "id-c1"].join(""),
  ASSISTANT_GOOGLE_CLIENT_SECRET: ["GOCSPX-", "plantedSecret0123"].join(""),
  ASSISTANT_GOOGLE_REFRESH_TOKEN: ["1//", "plantedRefresh0123456789"].join(""),
  ASSISTANT_ANTHROPIC_API_KEY: ["sk-ant-api03-", "plantedClaudeKey0123456789"].join(""),
  ASSISTANT_GITHUB_TOKEN: ["github_pat_", "plantedGitHub0123456789"].join(""),
  ASSISTANT_GITHUB_NOTIFICATIONS_TOKEN: ["ghp_", "plantedNotifications012345"].join(""),
};

describe("where the Assistant runs (ASSISTANT_ISOLATION)", () => {
  it("is a process on the Mac unless the owner chose its Docker container", () => {
    expect(assistantIsolationFromEnv({})).toBe("process");
    expect(assistantIsolationFromEnv({ ASSISTANT_ISOLATION: "process" })).toBe("process");
    expect(assistantIsolationFromEnv({ ASSISTANT_ISOLATION: " docker " })).toBe("docker");
    expect(assistantIsolationFromEnv({ ASSISTANT_ISOLATION: "vm" })).toBe("process");
  });
});

describe("the Assistant in its Docker container", () => {
  it("runs under its runner's own names, so a second runner (the contract test's) leaves the owner's Assistant alone", async () => {
    const { instance, containers } = inContainer({ ASSISTANT_CONNECTORS: "demo" }, new FakeAssistantContainers({ names: assistantContainerNames("-contract-9z") }));

    expect(await instance.github()).toEqual({ github: "demo", notifications: "demo" });

    expect(containers.specs[0]).toMatchObject({ name: "sf-assistant-contract-9z", network: "sf-assistant-contract-9z" });
  });

  it("starts in its locked-down container on the internal network, with a gateway beside it on the Mac that holds every token", async () => {
    const { instance, containers, dataDir } = inContainer(PLANTED);

    expect(await instance.github()).toEqual({ github: "connected", notifications: "connected" });

    expect(containers.specs).toHaveLength(1);
    const [spec] = containers.specs;
    expect(spec).toMatchObject({ image: ASSISTANT_IMAGE, network: ASSISTANT_NETWORK, readOnlyRootfs: true, publishedPorts: [] });
    // Its one writable mount, its data folder, and its Skills folder read-only.
    expect(spec!.mounts).toEqual([
      { type: "bind", source: dataDir, target: dataDir, readOnly: false },
      { type: "bind", source: `${dataDir}-skills`, target: `${dataDir}-skills`, readOnly: true },
    ]);
    expect(spec!.env).toEqual({
      ASSISTANT_DATA_DIR: dataDir,
      ASSISTANT_CHANNEL: "stdio",
      ASSISTANT_GATEWAY_URL: "http://sf-assistant-gateway:8080",
      ASSISTANT_GATEWAY_GITHUB: "1",
      ASSISTANT_GATEWAY_GITHUB_NOTIFICATIONS: "1",
      ASSISTANT_GATEWAY_CLAUDE: "api-key",
    });
    // The relay leads to the gateway on the Mac, which is up before the container starts.
    expect(containers.prepared).toEqual([{ gatewayPort: expect.any(Number), image: ASSISTANT_IMAGE }]);
    expect(instance.gatewayInfo()?.pid).toBeGreaterThan(0);
    expect(instance.isolation()).toEqual({ mode: "docker" });
  });

  it("gets the gateway's key as the first line on its stdin; no credential and no key is in its env, its argv, its mount or its spec (planted-token scan)", async () => {
    const { instance, containers } = inContainer(PLANTED);
    await instance.github();

    const [first] = containers.firstLines;
    const key = (JSON.parse(first!) as { gatewayKey: string }).gatewayKey;
    expect(key).toMatch(/^sf-gateway-/);
    const seen = JSON.stringify({ specs: containers.specs, args: containers.runArgs, prepared: containers.prepared });
    for (const secret of [...Object.values(PLANTED), key]) expect(seen).not.toContain(secret);
    expect(seen).not.toContain("sf-gateway-");
  });

  it("answers Tasks and sends digests from inside the container, over JSON lines", async () => {
    const { instance, containers } = inContainer({ ASSISTANT_CONNECTORS: "demo" });
    const { reports, onReport } = collect();
    const beats: AssistantHeartbeatReport[] = [];

    await instance.startTask({ taskId: "t1", text: "TOML parsers for Node" }, onReport);
    await instance.heartbeat({ heartbeatId: "h1", at: "2026-12-04T06:00:00.000Z", digest: true, timeZone: "UTC" }, async (report) => void beats.push(report));

    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ type: "Answered", taskId: "t1" }));
    await vi.waitFor(() => expect(beats[0]).toMatchObject({ type: "HeartbeatReported", heartbeatId: "h1" }));
    expect(containers.specs).toHaveLength(1);
  });

  it("proposes actions, reviews its memory and reads its access log from inside the container, over JSON lines", async () => {
    const { instance } = inContainer({ ASSISTANT_CONNECTORS: "demo" });
    const { reports, onReport } = collect();

    await instance.startTask({ taskId: "t1", text: "send dana@example.com: Friday at 10 works." }, onReport);
    await vi.waitFor(() => expect(reports.at(-1)?.type).toBe("Answered"));
    expect(reports.some((report) => report.type === "ActionProposed")).toBe(true);
    expect(await instance.decideAction({ actionId: "t1:action:1", approved: false })).toEqual({ performed: false, detail: "Rejected by the owner." });

    const page = await instance.listMemory({ limit: 10 });
    expect(page.entries.map((entry) => entry.request)).toContain("send dana@example.com: Friday at 10 works.");
    expect(await instance.changeMemory({ forgetEverything: true })).toMatchObject({ forgotten: 1 });
    expect((await instance.listMemory({ limit: 10 })).entries).toEqual([]);
    expect(Array.isArray(await instance.accessLog())).toBe(true);
    // Without a Gmail MCP connection it counts nothing, and the factory lets the run go ahead (spec #225).
    await expect(instance.countUnreadMail({ from: "ops@example.com" })).rejects.toThrow(/There is no MCP connection on gmailmcp\.googleapis\.com/);
  });

  it("has a gateway beside it even when it holds nothing, since the gateway is the container's only way out (web pages included)", async () => {
    const { instance, containers } = inContainer({});

    await instance.github();

    expect(containers.prepared[0]?.gatewayPort).toEqual(expect.any(Number));
    expect(containers.specs[0]!.env.ASSISTANT_GATEWAY_URL).toBe("http://sf-assistant-gateway:8080");
  });

  it("with Docker not running: Tasks and the digest fail with the plain reason, and nothing starts on the Mac instead", async () => {
    const problem = "Docker isn't running, so the Assistant can't start in its container. Start Docker Desktop.";
    const { instance, containers } = inContainer({ ASSISTANT_CONNECTORS: "demo" }, new FakeAssistantContainers({ problem: () => problem }));

    await expect(instance.startTask({ taskId: "t1", text: "hello" }, async () => {})).rejects.toThrow(problem);
    await expect(instance.heartbeat({ heartbeatId: "h1", at: "2026-12-04T06:00:00.000Z", digest: true, timeZone: "UTC" }, async () => {})).rejects.toThrow(problem);

    expect(containers.specs).toEqual([]);
    expect(instance.processInfo()).toBeUndefined();
    expect(instance.gatewayInfo()).toBeUndefined();
    expect(instance.isolation()).toEqual({ mode: "docker", problem });
  });

  it("with an image older than the factory's code, or with no label saying, still starts, and says so on the card and in the log", async () => {
    const stale = "The Assistant's image is older than the factory's code. Rebuild it with `make assistant-image`, then restart.";
    for (const imageCode of [() => "an-older-hash", () => undefined]) {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { instance } = inContainer({ ASSISTANT_CONNECTORS: "demo" }, new FakeAssistantContainers({ imageCode }));
      const { reports, onReport } = collect();
      await instance.startTask({ taskId: "t1", text: "hello" }, onReport);

      await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ type: "Answered", taskId: "t1" }));
      expect(instance.isolation()).toEqual({ mode: "docker", problem: stale });
      expect(logged).toHaveBeenCalledWith(stale);
      logged.mockRestore();
    }
  });

  it("tries its container again on a restart after it couldn't start, saying again why not while it still can't", async () => {
    let problem: string | undefined = "Docker isn't running, so the Assistant can't start in its container. Start Docker Desktop.";
    const { instance, containers } = inContainer({}, new FakeAssistantContainers({ problem: () => problem }));
    await expect(instance.github()).rejects.toThrow(/Docker isn't running/);

    await expect(instance.restart()).rejects.toThrow(/Docker isn't running/);
    problem = undefined;
    await instance.restart();

    expect(containers.specs).toHaveLength(1);
    expect(instance.isolation()).toEqual({ mode: "docker" });
  });

  it("starts at the next Task once Docker is running, and the problem clears", async () => {
    const missing = "The Assistant's image software-factory-assistant is missing. Build it with `make assistant-image`.";
    let problem: string | undefined = missing;
    const { instance, containers } = inContainer({}, new FakeAssistantContainers({ problem: () => problem }));
    // What the model card hears, so it shows Needs attention and clears it without waiting for a save.
    const heard: { mode: string; problem?: string }[] = [];
    instance.onIsolationChanged((isolation) => heard.push(isolation));
    await expect(instance.github()).rejects.toThrow(/make assistant-image/);
    await expect(instance.github()).rejects.toThrow(/make assistant-image/);

    problem = undefined;
    const { reports, onReport } = collect();
    await instance.startTask({ taskId: "t1", text: "again" }, onReport);

    await vi.waitFor(() => expect(reports.at(-1)).toMatchObject({ type: "Answered", taskId: "t1" }));
    expect(containers.specs).toHaveLength(1);
    expect(instance.isolation()).toEqual({ mode: "docker" });
    // Once when it went wrong (not again while it stayed wrong), once when it cleared.
    expect(heard).toEqual([{ mode: "docker", problem: missing }, { mode: "docker" }]);
  });

  it("switching where it runs restarts it, failing the Tasks in flight as any restart does", async () => {
    let env: Record<string, string> = { PATH: process.env.PATH ?? "", ASSISTANT_ISOLATION: "docker", ASSISTANT_CANNED_DELAY_MS: "10000" };
    const { instance, containers } = inContainer(() => env);
    const first = collect();
    await instance.startTask({ taskId: "t1", text: "slow" }, first.onReport);

    env = { PATH: process.env.PATH ?? "", ASSISTANT_ISOLATION: "process" };
    await instance.restart();

    // The canned Assistant's one step may arrive before the restart: it ends no Task.
    expect(first.reports.filter((report) => report.type !== "Progressed")).toEqual([{ type: "Failed", taskId: "t1", reason: "The Assistant restarted with its new connections, so it stopped this Task." }]);
    expect(instance.isolation()).toEqual({ mode: "process" });
    expect(containers.specs).toHaveLength(1);
    const second = collect();
    await instance.startTask({ taskId: "t2", text: "again" }, second.onReport);
    await vi.waitFor(() => expect(second.reports.at(-1)).toMatchObject({ type: "Answered", taskId: "t2" }));
  });
});

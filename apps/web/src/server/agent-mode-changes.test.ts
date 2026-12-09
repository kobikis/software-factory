import { createForeman, type RunningAgentMode } from "@software-factory/foreman";
import { createFakePorts } from "@software-factory/foreman/fakes";
import { describe, expect, it } from "vitest";
import { createAgentModeChanges, FakeDocker, FakeServiceController, isUnderService, LaunchdServiceController } from "./agent-mode-changes";

// Factory settings → Agents' server side: switching to real agents checks what it can first (Docker,
// the sandbox image, a Claude credential) behind fakes, saves only when they pass or the owner
// saves anyway, refuses values the env file sets, and restarts only under the service.

const PRETEND: RunningAgentMode = { mode: "pretend", sandboxImage: "software-factory-sandbox", sources: { mode: "default", sandboxImage: "default" } };

async function setup(options: { docker?: FakeDocker; credential?: boolean; running?: RunningAgentMode; service?: FakeServiceController } = {}) {
  const ports = createFakePorts();
  const foreman = createForeman(ports);
  await foreman.ready();
  const docker = options.docker ?? new FakeDocker({ reachable: true, images: ["software-factory-sandbox"] });
  const service = options.service ?? new FakeServiceController({ underService: false });
  const changes = createAgentModeChanges({
    foreman,
    docker,
    service,
    running: () => options.running ?? PRETEND,
    hasClaudeCredential: () => options.credential ?? true,
  });
  return { foreman, ports, changes, docker, service };
}

describe("checking what real agents need", () => {
  it("passes when Docker runs, the image is built and there is a Claude credential", async () => {
    const { changes } = await setup();
    expect(await changes.check({})).toEqual({
      ok: true,
      ready: true,
      prerequisites: [
        { id: "docker", ok: true, message: "Docker is running." },
        { id: "image", ok: true, message: "The sandbox image software-factory-sandbox is built." },
        { id: "claude", ok: true, message: "There is a Claude credential." },
      ],
    });
  });

  it("says what's missing in plain words", async () => {
    const { changes } = await setup({ docker: new FakeDocker({ reachable: false, images: [] }), credential: false });
    const result = await changes.check({ sandboxImage: "my-image" });
    expect(result).toEqual({
      ok: true,
      ready: false,
      prerequisites: [
        { id: "docker", ok: false, message: "Docker isn't running. Start Docker Desktop." },
        { id: "image", ok: false, message: "Can't look for the sandbox image my-image until Docker is running." },
        {
          id: "claude",
          ok: false,
          message: "There's no Claude credential. Paste an API key on Factory settings → Claude for the factory, or set ANTHROPIC_API_KEY in the env file.",
        },
      ],
    });
  });

  it("names the image to build when Docker runs without it", async () => {
    const { changes } = await setup({ docker: new FakeDocker({ reachable: true, images: [] }) });
    const result = await changes.check({});
    expect(result).toMatchObject({ ready: false, prerequisites: [{ ok: true }, { id: "image", ok: false, message: "The sandbox image software-factory-sandbox isn't built. Run make image." }, { ok: true }] });
  });

  it("checks the env file's image when it sets one, and refuses a name that isn't one", async () => {
    const docker = new FakeDocker({ reachable: true, images: ["env-image"] });
    const { changes } = await setup({ docker, running: { ...PRETEND, sandboxImage: "env-image", sources: { mode: "default", sandboxImage: "env" } } });
    expect(await changes.check({ sandboxImage: "ignored" })).toMatchObject({ ready: true });
    expect(docker.inspected).toEqual(["env-image"]);

    const { changes: other } = await setup();
    expect(await other.check({ sandboxImage: "--rm" })).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("sandbox image") });
  });
});

describe("saving the agent mode", () => {
  it("saves real agents when the checks pass, records SettingsChanged and asks for a restart", async () => {
    const { changes, foreman, ports } = await setup();
    expect(await changes.save({ agentMode: "real" })).toEqual({ ok: true, message: "Saved. Restart the factory to use this." });
    expect(foreman.settings().agentMode).toBe("real");
    expect((await ports.eventLog.read()).some((record) => record.type === "SettingsChanged")).toBe(true);
  });

  it("refuses real agents while a check fails, unless the owner saves anyway", async () => {
    const { changes, foreman } = await setup({ docker: new FakeDocker({ reachable: true, images: [] }) });
    const refused = await changes.save({ agentMode: "real" });
    expect(refused).toMatchObject({
      ok: false,
      status: 409,
      error: "Real agents aren't ready: The sandbox image software-factory-sandbox isn't built. Run make image.",
      prerequisites: expect.any(Array),
    });
    expect(foreman.settings().agentMode).toBe("pretend");

    expect(await changes.save({ agentMode: "real", override: true })).toMatchObject({ ok: true });
    expect(foreman.settings().agentMode).toBe("real");
  });

  it("checks the image being saved with it", async () => {
    const docker = new FakeDocker({ reachable: true, images: ["new-image"] });
    const { changes, foreman } = await setup({ docker });
    expect(await changes.save({ agentMode: "real", sandboxImage: "new-image" })).toMatchObject({ ok: true });
    expect(docker.inspected).toEqual(["new-image"]);
    expect(foreman.settings()).toMatchObject({ agentMode: "real", sandboxImage: "new-image" });
  });

  it("saves pretend agents and a new image without checks", async () => {
    const docker = new FakeDocker({ reachable: false, images: [] });
    const { changes, foreman } = await setup({ docker });
    expect(await changes.save({ agentMode: "pretend", sandboxImage: "other" })).toEqual({ ok: true, message: "Saved." });
    expect(foreman.settings()).toMatchObject({ agentMode: "pretend", sandboxImage: "other" });
    expect(docker.inspected).toEqual([]);
  });

  it("refuses values the env file sets", async () => {
    const { changes, foreman } = await setup({ running: { ...PRETEND, sources: { mode: "env", sandboxImage: "env" } } });
    expect(await changes.save({ agentMode: "real", override: true })).toEqual({
      ok: false,
      status: 409,
      error: "The agent mode is set in the env file (FACTORY_AGENT_RUNNER). Change it there.",
    });
    expect(await changes.save({ sandboxImage: "other" })).toEqual({
      ok: false,
      status: 409,
      error: "The sandbox image is set in the env file (FACTORY_SANDBOX_IMAGE). Change it there.",
    });
    expect(foreman.settings()).toMatchObject({ agentMode: "pretend", sandboxImage: "software-factory-sandbox" });
  });

  it("refuses what isn't a change", async () => {
    const { changes } = await setup();
    expect(await changes.save({})).toEqual({ ok: false, status: 400, error: "Say which agent mode or sandbox image to save." });
    expect(await changes.save({ agentMode: "docker" })).toEqual({ ok: false, status: 400, error: "The agent mode is either pretend or real." });
  });
});

describe("restarting the factory", () => {
  it("restarts under the always-on service", async () => {
    const service = new FakeServiceController({ underService: true });
    const { changes } = await setup({ service });
    expect(changes.restart()).toEqual({ ok: true, message: "Restarting. The factory is back in about 10 seconds." });
    expect(service.restarts).toBe(1);
  });

  it("is refused with a plain message otherwise", async () => {
    const service = new FakeServiceController({ underService: false });
    const { changes } = await setup({ service });
    expect(changes.restart()).toEqual({
      ok: false,
      status: 409,
      error: "The factory isn't running as the always-on service, so it can't restart itself. Stop it and start it again the way you started it.",
    });
    expect(service.restarts).toBe(0);
  });
});

describe("knowing it runs as the always-on service", () => {
  it("by the LaunchAgent's label, which its plist sets and launchd names the job by", () => {
    expect(isUnderService({ FACTORY_SERVICE_LABEL: "local.software-factory" })).toBe(true);
    expect(isUnderService({ XPC_SERVICE_NAME: "local.software-factory" })).toBe(true);
    expect(isUnderService({ XPC_SERVICE_NAME: "application.com.apple.Terminal.123" })).toBe(false);
    expect(isUnderService({})).toBe(false);
  });

  it("never restarts a server that isn't under it", () => {
    const controller = new LaunchdServiceController({});
    expect(controller.underService).toBe(false);
    expect(() => controller.restart()).not.toThrow();
  });
});

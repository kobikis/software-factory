import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  ASSISTANT_CONTAINER,
  ASSISTANT_EGRESS_NETWORK,
  ASSISTANT_IMAGE,
  ASSISTANT_NETWORK,
  ASSISTANT_RELAY,
  assistantContainerSpec,
  ContainerUnavailable,
  DockerAssistantContainers,
  dockerRunArgs,
  type DockerCli,
} from "./assistant-container.ts";

const DATA_DIR = "/Users/owner/.local/share/software-factory/assistant";
const USER = { uid: 501, gid: 20 };

function spec(env: Record<string, string> = { ASSISTANT_DATA_DIR: DATA_DIR, ASSISTANT_CHANNEL: "stdio" }) {
  return assistantContainerSpec({ dataDir: DATA_DIR, env, user: USER });
}

/** The value after each `flag` in `args`. */
function valuesOf(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, index) => (arg === flag ? [args[index + 1]!] : []));
}

describe("the Assistant's container, as one function builds it (ADR-0004, amendment)", () => {
  it("is locked down: its own user, a read-only root, no capabilities, no new privileges, limits and a tmpfs /tmp", () => {
    expect(spec()).toMatchObject({
      name: ASSISTANT_CONTAINER,
      image: ASSISTANT_IMAGE,
      user: "501:20",
      readOnlyRootfs: true,
      capDrop: ["ALL"],
      capAdd: [],
      securityOpt: ["no-new-privileges"],
      privileged: false,
      memory: "1g",
      cpus: "1",
      pidsLimit: 256,
      tmpfs: { "/tmp": "rw,noexec,nosuid,nodev,size=64m" },
      workdir: `${DATA_DIR}/workspace`,
      init: true,
    });
  });

  it("has one writable mount, the Assistant's private store, and nothing else of the Mac's", () => {
    expect(spec().mounts).toEqual([{ type: "bind", source: DATA_DIR, target: DATA_DIR, readOnly: false }]);
  });

  it("mounts its Skills folder read-only at the same path, when given one, and says so to docker run", () => {
    const skillsDir = `${DATA_DIR}-skills`;
    const built = assistantContainerSpec({ dataDir: DATA_DIR, skillsDir, env: {}, user: USER });

    expect(built.mounts).toEqual([
      { type: "bind", source: DATA_DIR, target: DATA_DIR, readOnly: false },
      { type: "bind", source: skillsDir, target: skillsDir, readOnly: true },
    ]);
    expect(valuesOf(dockerRunArgs(built), "--mount")).toEqual([
      `type=bind,source=${DATA_DIR},target=${DATA_DIR}`,
      `type=bind,source=${skillsDir},target=${skillsDir},readonly`,
    ]);
  });

  it("refuses a Skills folder it couldn't mount safely", () => {
    expect(() => assistantContainerSpec({ dataDir: DATA_DIR, skillsDir: "skills", env: {}, user: USER })).toThrow("Skills folder must be an absolute path");
    expect(() => assistantContainerSpec({ dataDir: DATA_DIR, skillsDir: "/a,readonly=false", env: {}, user: USER })).toThrow("without commas");
  });

  it("has no network but the internal one that reaches only the gateway, and publishes no port", () => {
    const built = spec();
    expect(built.network).toBe(ASSISTANT_NETWORK);
    expect(built.publishedPorts).toEqual([]);
  });

  it("carries exactly the env it is given", () => {
    expect(spec({ ASSISTANT_DATA_DIR: DATA_DIR, ASSISTANT_RUNTIME: "agent-sdk" }).env).toEqual({ ASSISTANT_DATA_DIR: DATA_DIR, ASSISTANT_RUNTIME: "agent-sdk" });
  });

  it("refuses to run the Assistant as root", () => {
    expect(() => assistantContainerSpec({ dataDir: DATA_DIR, env: {}, user: { uid: 0, gid: 0 } })).toThrow(/root/);
  });

  it("refuses a data folder that isn't a plain absolute path", () => {
    for (const dataDir of ["relative/assistant", "/Users/owner/a,b", "/Users/owner/a\nb"]) {
      expect(() => assistantContainerSpec({ dataDir, env: {}, user: USER })).toThrow(/data folder/);
    }
  });

  it("becomes `docker run -i` arguments that say the same, and nothing more", () => {
    const args = dockerRunArgs(spec());

    expect(args.slice(0, 4)).toEqual(["run", "-i", "--rm", "--name"]);
    expect(valuesOf(args, "--user")).toEqual(["501:20"]);
    expect(args).toContain("--read-only");
    expect(valuesOf(args, "--cap-drop")).toEqual(["ALL"]);
    expect(valuesOf(args, "--security-opt")).toEqual(["no-new-privileges"]);
    expect(valuesOf(args, "--memory")).toEqual(["1g"]);
    expect(valuesOf(args, "--cpus")).toEqual(["1"]);
    expect(valuesOf(args, "--pids-limit")).toEqual(["256"]);
    expect(valuesOf(args, "--tmpfs")).toEqual(["/tmp:rw,noexec,nosuid,nodev,size=64m"]);
    expect(valuesOf(args, "--network")).toEqual([ASSISTANT_NETWORK]);
    expect(valuesOf(args, "--mount")).toEqual([`type=bind,source=${DATA_DIR},target=${DATA_DIR}`]);
    expect(valuesOf(args, "--workdir")).toEqual([`${DATA_DIR}/workspace`]);
    expect(valuesOf(args, "--env")).toEqual([`ASSISTANT_DATA_DIR=${DATA_DIR}`, "ASSISTANT_CHANNEL=stdio"]);
    expect(args).toContain("--init");
    for (const forbidden of ["-p", "--publish", "-P", "--publish-all", "--privileged", "--cap-add", "-v", "--volume", "--volumes-from", "--pid", "--ipc", "--add-host"]) {
      expect(args).not.toContain(forbidden);
    }
    expect(args.slice(-3)).toEqual([ASSISTANT_IMAGE, "node", "/app/packages/assistant/src/zone/main.ts"]);
  });
});

/** A scripted Docker CLI: records each call, and answers with `answer` (throwing to fail one). */
function scriptedDocker(answer: (args: readonly string[]) => string = () => "") {
  const calls: string[][] = [];
  const docker: DockerCli = async (args) => {
    calls.push([...args]);
    return answer(args);
  };
  return { calls, docker };
}

describe("starting and stopping the container on Docker", () => {
  it("runs `docker run -i` with the spec's arguments alone, and removes the container when stopped", async () => {
    const spawned: string[][] = [];
    const { calls, docker } = scriptedDocker();
    const containers = new DockerAssistantContainers({
      docker,
      user: USER,
      spawnDocker: (args) => {
        spawned.push([...args]);
        return spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: ["pipe", "pipe", "inherit"] });
      },
    });

    const running = containers.run(spec());
    running.stop();

    expect(spawned).toEqual([dockerRunArgs(spec())]);
    await new Promise<void>((done) => running.child.once("exit", () => done()));
    expect(calls).toContainEqual(["rm", "-f", ASSISTANT_CONTAINER]);
  });
});

describe("making ready the Assistant's network and its relay to the gateway", () => {
  const prepare = (docker: DockerCli) => new DockerAssistantContainers({ docker, user: USER }).prepare({ gatewayPort: 54321, image: ASSISTANT_IMAGE });

  it("makes an internal network for the Assistant, and the relay on it and on its own way to the host, passing TCP to the gateway's port", async () => {
    const { calls, docker } = scriptedDocker((args) => {
      if (args[0] === "network" && args[1] === "inspect") throw new Error("No such network");
      return "";
    });

    await prepare(docker);

    expect(calls).toContainEqual(["network", "create", "--internal", ASSISTANT_NETWORK]);
    expect(calls).toContainEqual(["network", "create", ASSISTANT_EGRESS_NETWORK]);
    const relay = calls.find((call) => call[0] === "run")!;
    expect(valuesOf(relay, "--name")).toEqual([ASSISTANT_RELAY]);
    expect(valuesOf(relay, "--network")).toEqual([ASSISTANT_EGRESS_NETWORK]);
    expect(valuesOf(relay, "--add-host")).toEqual(["host.docker.internal:host-gateway"]);
    expect(valuesOf(relay, "--cap-drop")).toEqual(["ALL"]);
    expect(valuesOf(relay, "--security-opt")).toEqual(["no-new-privileges"]);
    expect(valuesOf(relay, "--user")).toEqual(["501:20"]);
    expect(relay).toContain("--read-only");
    expect(relay).not.toContain("-p");
    expect(relay.at(-1)).toBe("54321");
    // On the Assistant's network it answers as the gateway's name; the Assistant's own container is on no other network.
    expect(calls).toContainEqual(["network", "connect", "--alias", "sf-assistant-gateway", ASSISTANT_NETWORK, ASSISTANT_RELAY]);
    // A stale Assistant container from before is gone before a new one starts.
    expect(calls).toContainEqual(["rm", "-f", ASSISTANT_CONTAINER]);
  });

  it("refuses an Assistant network that isn't internal, since the Assistant could reach anywhere on it", async () => {
    const { docker } = scriptedDocker((args) => (args[0] === "network" && args[1] === "inspect" && args.at(-1) === ASSISTANT_NETWORK ? "false\n" : "true\n"));

    await expect(prepare(docker)).rejects.toThrow(/isn't internal/);
  });

  it("says plainly when Docker isn't running, and makes nothing", async () => {
    const { calls, docker } = scriptedDocker((args) => {
      if (args[0] === "version") throw new Error("Cannot connect to the Docker daemon at unix:///var/run/docker.sock");
      return "";
    });

    const failure = await prepare(docker).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ContainerUnavailable);
    expect((failure as Error).message).toMatch(/^Docker isn't running, so the Assistant can't start in its container\./);
    expect((failure as Error).message).toContain("A process on this Mac");
    expect(calls.filter((call) => call[0] !== "version")).toEqual([]);
  });

  it("reads which zone code the image holds from its label, or none when it has no label", async () => {
    const withLabels = (labels: string) =>
      scriptedDocker((args) => (args[0] === "image" && args[1] === "inspect" ? labels : args[0] === "network" && args[1] === "inspect" ? "true\n" : ""));
    const labelled = withLabels(`${JSON.stringify({ "software-factory.assistant-code": "abc123", other: "x" })}\n`);
    const unlabelled = withLabels("null\n");

    expect(await prepare(labelled.docker)).toEqual({ code: "abc123" });
    expect(labelled.calls).toContainEqual(["image", "inspect", "--format", "{{json .Config.Labels}}", ASSISTANT_IMAGE]);
    expect(await prepare(unlabelled.docker)).toEqual({ code: undefined });
  });

  it("says plainly when the image is missing, naming how to build it", async () => {
    const { docker } = scriptedDocker((args) => {
      if (args[0] === "image" && args[1] === "inspect") throw new Error("No such image");
      return "";
    });

    const failure = await prepare(docker).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ContainerUnavailable);
    expect((failure as Error).message).toMatch(/The Assistant's image software-factory-assistant is missing/);
    expect((failure as Error).message).toContain("make assistant-image");
  });
});

describe("a runner with names of its own (the opt-in contract test's), beside the owner's running Assistant", () => {
  const DEFAULT_NAMES = [ASSISTANT_CONTAINER, ASSISTANT_NETWORK, ASSISTANT_EGRESS_NETWORK, ASSISTANT_RELAY];

  it("prepares, runs and stops under its own names, and never touches the default ones", async () => {
    const { calls, docker } = scriptedDocker((args) => {
      if (args[0] === "network" && args[1] === "inspect") throw new Error("No such network");
      return "";
    });
    const spawned: string[][] = [];
    const containers = new DockerAssistantContainers({
      docker,
      user: USER,
      nameSuffix: "-contract-1a2b",
      spawnDocker: (args) => {
        spawned.push([...args]);
        return spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: ["pipe", "pipe", "inherit"] });
      },
    });

    await containers.prepare({ gatewayPort: 54321, image: ASSISTANT_IMAGE });
    const running = containers.run(assistantContainerSpec({ dataDir: DATA_DIR, env: {}, user: USER, names: containers.names }));
    running.stop();
    await new Promise<void>((done) => running.child.once("exit", () => done()));

    expect(containers.names).toEqual({
      container: "sf-assistant-contract-1a2b",
      network: "sf-assistant-contract-1a2b",
      egressNetwork: "sf-assistant-egress-contract-1a2b",
      relay: "sf-assistant-relay-contract-1a2b",
    });
    expect(calls).toContainEqual(["rm", "-f", "sf-assistant-contract-1a2b"]);
    expect(calls).toContainEqual(["rm", "-f", "sf-assistant-relay-contract-1a2b"]);
    expect(calls).toContainEqual(["network", "create", "--internal", "sf-assistant-contract-1a2b"]);
    expect(calls).toContainEqual(["network", "create", "sf-assistant-egress-contract-1a2b"]);
    expect(calls).toContainEqual(["network", "connect", "--alias", "sf-assistant-gateway", "sf-assistant-contract-1a2b", "sf-assistant-relay-contract-1a2b"]);
    expect(valuesOf(spawned[0]!, "--name")).toEqual(["sf-assistant-contract-1a2b"]);
    expect(valuesOf(spawned[0]!, "--network")).toEqual(["sf-assistant-contract-1a2b"]);
    for (const args of [...calls, ...spawned]) {
      for (const name of DEFAULT_NAMES) expect(args, args.join(" ")).not.toContain(name);
    }
  });

  it("uses today's names when given none", () => {
    expect(new DockerAssistantContainers({ user: USER }).names).toEqual({
      container: ASSISTANT_CONTAINER,
      network: ASSISTANT_NETWORK,
      egressNetwork: ASSISTANT_EGRESS_NETWORK,
      relay: ASSISTANT_RELAY,
    });
    expect(spec()).toMatchObject({ name: ASSISTANT_CONTAINER, network: ASSISTANT_NETWORK });
  });

  it("refuses a suffix that isn't a plain Docker name part", () => {
    for (const nameSuffix of ["contract", "-a b", "-a/b", "-A", "-"]) {
      expect(() => new DockerAssistantContainers({ user: USER, nameSuffix })).toThrow(/suffix/);
    }
  });
});

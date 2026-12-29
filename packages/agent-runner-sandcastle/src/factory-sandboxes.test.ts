import { describe, expect, it } from "vitest";
import { dockerCpus } from "./factory-sandboxes.ts";
import { factorySandboxes } from "./index.ts";

/** A container as Docker would show it. */
interface FakeContainer {
  readonly name: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly labels?: Readonly<Record<string, string>>;
  readonly image?: string;
}

/**
 * Docker's CLI over a set of containers, as far as finding and removing
 * sandboxes goes: `ps -a` with a name filter, `inspect` of one container's
 * config, and `rm -f`. `failing` names containers Docker won't remove.
 */
function fakeDocker(containers: FakeContainer[], options: { readonly failing?: readonly string[]; readonly down?: boolean } = {}) {
  const live = new Map(containers.map((container) => [container.name, container]));
  const removed: string[] = [];
  const calls: string[][] = [];
  const docker = async (args: readonly string[]): Promise<string> => {
    calls.push([...args]);
    if (options.down === true) throw new Error("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
    if (args[0] === "ps") {
      const filter = args[args.indexOf("--filter") + 1]!;
      const pattern = new RegExp(filter.replace(/^name=/, ""));
      return [...live.keys()].filter((name) => pattern.test(name)).map((name) => `${name}\n`).join("");
    }
    if (args[0] === "container" && args[1] === "inspect") {
      const container = live.get(args.at(-1)!);
      if (container === undefined) throw new Error(`Error: No such object: ${args.at(-1)}`);
      return `${JSON.stringify({ Env: Object.entries(container.env ?? {}).map(([key, value]) => `${key}=${value}`), Labels: container.labels ?? null, Image: container.image ?? "busybox" })}\n`;
    }
    if (args[0] === "rm" && args[1] === "-f") {
      for (const name of args.slice(2)) {
        if (options.failing?.includes(name)) throw new Error(`Error response from daemon: could not kill ${name}`);
        live.delete(name);
        removed.push(name);
      }
      return "";
    }
    throw new Error(`unexpected docker ${args.join(" ")}`);
  };
  return { docker, removed, calls, live };
}

const uuidName = (n: number) => `sandcastle-0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;

describe("factorySandboxes: sandboxes an earlier factory process left running", () => {
  it("stops and removes this factory's sandboxes from an earlier process, and nobody else's", async () => {
    const earlier = factorySandboxes({ instance: "/Users/owner/.local/share/software-factory/repos" });
    const otherFactory = factorySandboxes({ instance: "/tmp/another-factory/repos" });
    const lines: string[] = [];
    const { docker, removed, live } = fakeDocker([]);
    const now = factorySandboxes({ instance: "/Users/owner/.local/share/software-factory/repos", docker, log: (line) => lines.push(line) });
    for (const container of [
      { name: uuidName(1), env: { ...earlier.env("run-7"), PATH: "/usr/bin" } },
      { name: uuidName(2), env: earlier.env() },
      // Started by this process: one of its live Runs owns it.
      { name: uuidName(3), env: now.env("run-9") },
      { name: uuidName(4), env: otherFactory.env("run-1") },
      // Another Sandcastle user's, and the owner's own containers.
      { name: uuidName(5), env: { PATH: "/usr/bin" } },
      { name: "sandcastle-dev", labels: { "software-factory.last-stage": "1" } },
      { name: "postgres", env: earlier.env("run-7") },
      { name: "sf-sandbox-gateway", labels: { "software-factory.last-stage": "1" } },
    ]) {
      live.set(container.name, container);
    }

    await now.stopLeftovers();

    expect(removed.sort()).toEqual([uuidName(1), uuidName(2)]);
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.includes(uuidName(1)))).toContain("run-7");
  });

  it("stops the sandboxes a factory started before sandboxes were marked: a Sandcastle name, and a Repo image's label or the Base image", async () => {
    const { docker, removed } = fakeDocker([
      { name: uuidName(1), labels: { "software-factory.last-stage": "1" }, env: { PATH: "/usr/bin" } },
      { name: uuidName(4), image: "software-factory-sandbox:0123456789ab" },
      // Sandcastle's own default image name for another user's repo.
      { name: uuidName(5), image: "sandcastle:my-app" },
      // A marked sandbox of another factory keeps its image's label too: its mark says whose it is.
      { name: uuidName(2), labels: { "software-factory.last-stage": "1" }, env: factorySandboxes({ instance: "/elsewhere" }).env("run-3") },
      { name: uuidName(3), labels: { maintainer: "someone" } },
    ]);
    const now = factorySandboxes({ instance: "/repos", docker, log: () => {} });

    await now.stopLeftovers();

    expect(removed.sort()).toEqual([uuidName(1), uuidName(4)]);
  });

  it("warns about a sandbox it couldn't stop, and goes on with the others", async () => {
    const earlier = factorySandboxes({ instance: "/repos" });
    const warnings: string[] = [];
    const { docker, removed } = fakeDocker(
      [
        { name: uuidName(1), env: earlier.env("run-1") },
        { name: uuidName(2), env: earlier.env("run-2") },
      ],
      { failing: [uuidName(1)] },
    );
    const now = factorySandboxes({ instance: "/repos", docker, log: () => {}, warn: (line) => warnings.push(line) });

    await expect(now.stopLeftovers()).resolves.toBeUndefined();

    expect(removed).toEqual([uuidName(2)]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(uuidName(1));
  });

  it("warns and resolves when Docker can't be reached", async () => {
    const warnings: string[] = [];
    const { docker } = fakeDocker([], { down: true });
    const now = factorySandboxes({ instance: "/repos", docker, warn: (line) => warnings.push(line) });

    await expect(now.stopLeftovers()).resolves.toBeUndefined();

    expect(warnings).toHaveLength(1);
  });

  it("gives up waiting on Docker after its time limit, with a warning", async () => {
    const warnings: string[] = [];
    const now = factorySandboxes({ instance: "/repos", docker: () => new Promise(() => {}), warn: (line) => warnings.push(line), timeoutMs: 20 });

    await expect(now.stopLeftovers()).resolves.toBeUndefined();

    expect(warnings).toHaveLength(1);
  });

  it("logs nothing when there is nothing to stop", async () => {
    const lines: string[] = [];
    const { docker } = fakeDocker([]);
    const now = factorySandboxes({ instance: "/repos", docker, log: (line) => lines.push(line), warn: (line) => lines.push(line) });

    await now.stopLeftovers();

    expect(lines).toEqual([]);
  });
});

describe("factorySandboxes: shutting down", () => {
  it("removes the sandboxes this process has running, at once, when the factory is told to stop", () => {
    let stop: (() => void) | undefined;
    const removed: string[][] = [];
    const sandboxes = factorySandboxes({
      instance: "/repos",
      dockerSync: (args) => void removed.push([...args]),
      onShutdown: (handler) => {
        stop = handler;
      },
    });

    sandboxes.starting();
    sandboxes.started(uuidName(1));
    sandboxes.starting();
    sandboxes.started(uuidName(2));
    sandboxes.starting();
    sandboxes.started(uuidName(3));
    sandboxes.closed(uuidName(2));
    stop!();

    expect(removed).toEqual([["rm", "-f", uuidName(1), uuidName(3)]]);
  });

  it("does nothing at shutdown with no sandbox running, and never fails it", () => {
    const handlers: (() => void)[] = [];
    let calls = 0;
    const sandboxes = factorySandboxes({
      instance: "/repos",
      dockerSync: () => {
        calls += 1;
        throw new Error("docker went away");
      },
      onShutdown: (handler) => void handlers.push(handler),
    });

    sandboxes.starting();
    sandboxes.started(uuidName(1));
    sandboxes.closed(uuidName(1));
    handlers[0]!();
    sandboxes.starting();
    sandboxes.started(uuidName(2));
    expect(() => handlers[0]!()).not.toThrow();

    // Listens once, from the first sandbox on.
    expect(handlers).toHaveLength(1);
    expect(calls).toBe(1);
  });
});

describe("factorySandboxes: a Benchmark's, beside the live factory's", () => {
  it("stops only its own leftovers: not the live factory's, nor unmarked ones, which could only be an older live factory's", async () => {
    const live = factorySandboxes({ instance: "/Users/owner/.local/share/software-factory/repos" });
    const earlier = factorySandboxes({ instance: "/Users/owner/benchmark/repos" });
    const { docker, removed } = fakeDocker([
      { name: uuidName(1), env: live.env("run-1") },
      { name: uuidName(2), labels: { "software-factory.last-stage": "1" } },
      { name: uuidName(3), image: "software-factory-sandbox:0123456789ab" },
      { name: uuidName(4), env: earlier.env("run-2"), labels: { "software-factory.last-stage": "1" } },
    ]);

    await factorySandboxes({ instance: "/Users/owner/benchmark/repos", unmarked: "leave", docker, log: () => {} }).stopLeftovers();

    expect(removed).toEqual([uuidName(4)]);
  });

  it("the live factory leaves a Benchmark's sandboxes at work when it restarts", async () => {
    const benchmark = factorySandboxes({ instance: "/Users/owner/benchmark/repos", unmarked: "leave" });
    const { docker, removed } = fakeDocker([{ name: uuidName(1), env: benchmark.env("run-2"), labels: { "software-factory.last-stage": "1" } }]);

    await factorySandboxes({ instance: "/Users/owner/.local/share/software-factory/repos", docker, log: () => {} }).stopLeftovers();

    expect(removed).toEqual([]);
  });
});

describe("how many CPUs Docker has", () => {
  it("is what `docker info` says", async () => {
    const calls: (readonly string[])[] = [];

    expect(await dockerCpus(async (args) => (calls.push(args), "8\n"))).toBe(8);
    expect(calls).toEqual([["info", "--format", "{{.NCPU}}"]]);
  });

  it("is unknown when Docker is down or says something else", async () => {
    expect(await dockerCpus(async () => Promise.reject(new Error("Cannot connect to the Docker daemon")))).toBeUndefined();
    for (const said of ["", "0\n", "<no value>\n"]) expect(await dockerCpus(async () => said)).toBeUndefined();
  });
});

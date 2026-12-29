import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { BASE_IMAGE_REPOSITORY, errorText } from "@software-factory/foreman";
import type { DockerCli } from "./sandbox-network.ts";

/**
 * The marks the factory puts on every sandbox container it starts, as
 * `docker run -e` variables (Sandcastle 0.18.0's Docker provider takes no
 * labels and no extra `docker run` flags, but passes its `env` that way):
 * which factory (`instance`), which of its processes, and which Run. Docker
 * sets them with the container, so no sandbox runs unmarked, and
 * `docker inspect` shows them. None is secret.
 */
export const SANDBOX_INSTANCE_VAR = "SOFTWARE_FACTORY_INSTANCE";
export const SANDBOX_PROCESS_VAR = "SOFTWARE_FACTORY_PROCESS";
export const SANDBOX_RUN_VAR = "SOFTWARE_FACTORY_RUN";

/** The label every image the factory builds for a Target Repo carries (its last stage), which its containers inherit. The Base image has none. */
export const FACTORY_IMAGE_LABEL = "software-factory.last-stage";

/** The names Sandcastle gives the containers it starts: `sandcastle-<uuid>`. */
const SANDCASTLE_NAME = /^sandcastle-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How long the factory waits on Docker for its leftover sandboxes at start, before it goes on without. */
export const LEFTOVER_SANDBOXES_TIMEOUT_MS = 60_000;

/** How long removing this process's sandboxes may take when it is told to stop: launchd kills it 20 seconds after SIGTERM. */
const SHUTDOWN_TIMEOUT_MS = 15_000;

export interface FactorySandboxesOptions {
  /**
   * What tells this factory from another on the same Docker host: its clones
   * folder (FACTORY_REPOS_DIR), which every sandbox it starts works in.
   * Sandboxes are marked with a hash of it.
   */
  readonly instance: string;
  /**
   * What `stopLeftovers` does with a sandbox no factory marked, which an
   * older live factory left. Default: stop it. A Benchmark leaves it: it
   * can't be its own.
   */
  readonly unmarked?: "stop" | "leave";
  /** Docker's CLI. Default: `docker` on PATH. */
  readonly docker?: DockerCli;
  /** Docker's CLI, waited on synchronously, for shutdown. Default: `docker` on PATH. */
  readonly dockerSync?: (args: readonly string[]) => void;
  /** Calls `stop` when the factory is told to stop (SIGTERM, SIGINT). Default: the process's signals. */
  readonly onShutdown?: (stop: () => void) => void;
  /** One line per sandbox stopped. Default: console.log. */
  readonly log?: (line: string) => void;
  /** A sandbox that couldn't be stopped, or Docker that couldn't be asked. Default: console.warn. */
  readonly warn?: (line: string) => void;
  /** Default: LEFTOVER_SANDBOXES_TIMEOUT_MS. */
  readonly timeoutMs?: number;
}

/**
 * The sandbox containers this factory process starts, and the ones an
 * earlier process of it left behind. A process killed with its Runs at work
 * (`launchctl kickstart -k`, a crash) never stops their sandboxes, whose
 * agents would go on working beside the Runs recovery starts again.
 */
export interface FactorySandboxes {
  /** The marks for a sandbox this process starts, for `runId` if it is a Run's. */
  env(runId?: string): Readonly<Record<string, string>>;
  /**
   * A sandbox is about to start, before Sandcastle makes its worktree: from
   * now on, stopping the factory removes this process's running sandboxes.
   */
  starting(): void;
  /** The sandbox container `name` started. */
  started(name: string): void;
  /** The sandbox container `name` was stopped and removed. */
  closed(name: string): void;
  /**
   * Stops and removes every sandbox an earlier process of this factory left,
   * and every unmarked one an older factory left (a Sandcastle name, and
   * FACTORY_IMAGE_LABEL or the Base image), logging a line for each. Leaves this process's own,
   * other factories', and every other container alone. Never rejects: what
   * fails is a warning.
   */
  stopLeftovers(): Promise<void>;
}

const realDocker: DockerCli = async (args) => (await promisify(execFile)("docker", [...args], { timeout: LEFTOVER_SANDBOXES_TIMEOUT_MS })).stdout;

/** How many CPUs Docker (Docker Desktop: its VM) has, or undefined when it doesn't say. */
export async function dockerCpus(docker: DockerCli = realDocker): Promise<number | undefined> {
  try {
    const cpus = Number((await docker(["info", "--format", "{{.NCPU}}"])).trim());
    return Number.isInteger(cpus) && cpus > 0 ? cpus : undefined;
  } catch {
    return undefined;
  }
}

const realDockerSync = (args: readonly string[]) => {
  execFileSync("docker", [...args], { stdio: "ignore", timeout: SHUTDOWN_TIMEOUT_MS });
};

const processSignals = (stop: () => void) => {
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
};

/** A container's marks and labels, as `docker inspect` shows its config. */
interface ContainerConfig {
  readonly Env?: readonly string[] | null;
  readonly Labels?: Readonly<Record<string, string>> | null;
  /** The image the container was started from, as named then. */
  readonly Image?: string;
}

export function factorySandboxes(options: FactorySandboxesOptions): FactorySandboxes {
  const instance = createHash("sha256").update(resolve(options.instance)).digest("hex").slice(0, 16);
  const processId = randomUUID();
  const docker = options.docker ?? realDocker;
  const log = options.log ?? ((line: string) => console.log(line));
  const warn = options.warn ?? ((line: string) => console.warn(line));
  const running = new Set<string>();
  let listening = false;

  /** A leftover's Run, `null` for one an older factory left unmarked, or undefined if it isn't a leftover of this factory. */
  function leftover(config: ContainerConfig): { readonly runId?: string } | null | undefined {
    const env = new Map(
      (config.Env ?? []).map((entry) => {
        const at = entry.indexOf("=");
        return [entry.slice(0, at), entry.slice(at + 1)] as const;
      }),
    );
    const marked = env.get(SANDBOX_INSTANCE_VAR);
    // Unmarked: an older factory's if it runs one of the factory's images, a Repo image (its label) or the Base image.
    if (marked === undefined) {
      if (options.unmarked === "leave") return undefined;
      const factoryImage = config.Labels?.[FACTORY_IMAGE_LABEL] !== undefined || (config.Image ?? "").startsWith(`${BASE_IMAGE_REPOSITORY}:`);
      return factoryImage ? null : undefined;
    }
    if (marked !== instance || env.get(SANDBOX_PROCESS_VAR) === processId) return undefined;
    const runId = env.get(SANDBOX_RUN_VAR);
    return runId === undefined ? {} : { runId };
  }

  async function stopOne(name: string): Promise<void> {
    let config: ContainerConfig;
    try {
      config = JSON.parse(await docker(["container", "inspect", "--format", "{{json .Config}}", name])) as ContainerConfig;
    } catch {
      // Gone since it was listed, or not one to read.
      return;
    }
    const found = leftover(config);
    if (found === undefined) return;
    const whose = found === null ? "an older factory, before sandboxes were marked" : `an earlier factory process${found.runId === undefined ? "" : `, Run ${found.runId}`}`;
    try {
      await docker(["rm", "-f", name]);
      log(`software-factory: stopped the sandbox ${name}, left running by ${whose}.`);
    } catch (error) {
      warn(`software-factory: couldn't stop the sandbox ${name}, left running by ${whose}: ${errorText(error)}. Stop it with docker rm -f ${name}.`);
    }
  }

  async function stopAll(): Promise<void> {
    let names: string[];
    try {
      names = (await docker(["ps", "-a", "--filter", "name=^sandcastle-", "--format", "{{.Names}}"]))
        .split("\n")
        .map((name) => name.trim())
        .filter((name) => SANDCASTLE_NAME.test(name));
    } catch (error) {
      warn(`software-factory: couldn't look for sandboxes an earlier factory process left running: ${errorText(error)}.`);
      return;
    }
    await Promise.all(names.map(stopOne));
  }

  return {
    env: (runId) => ({
      [SANDBOX_INSTANCE_VAR]: instance,
      [SANDBOX_PROCESS_VAR]: processId,
      ...(runId !== undefined && { [SANDBOX_RUN_VAR]: runId }),
    }),
    starting() {
      // Before Sandcastle's own shutdown hook, which removes sandboxes one at a time and then exits.
      if (listening) return;
      listening = true;
      (options.onShutdown ?? processSignals)(() => {
        if (running.size === 0) return;
        const names = [...running];
        running.clear();
        try {
          // One call: Docker removes them together.
          (options.dockerSync ?? realDockerSync)(["rm", "-f", ...names]);
        } catch {
          // Whatever is left, the next start stops.
        }
      });
    },
    started: (name) => void running.add(name),
    closed: (name) => void running.delete(name),
    async stopLeftovers() {
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<"timed out">((resolve) => {
        timer = setTimeout(() => resolve("timed out"), options.timeoutMs ?? LEFTOVER_SANDBOXES_TIMEOUT_MS);
        timer.unref?.();
      });
      try {
        if ((await Promise.race([stopAll(), timedOut])) === "timed out") {
          warn("software-factory: Docker took too long to stop the sandboxes an earlier factory process left running; the factory goes on without waiting.");
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASE_IMAGE_REPOSITORY,
  SANDBOX_BUILD_LOG_LINES,
  SANDBOX_BUILD_TIMEOUT_MS,
  type SandboxImageBuild,
  type SandboxImages,
} from "@software-factory/foreman";
import { hostAgentUser, type AgentUser } from "./sandbox-hardening.ts";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The factory's own sandbox definition, the Base image's (ADR-0018): a file
 * beside this package's source, worked out from this module's own path
 * rather than `new URL(…, import.meta.url)`, which a bundler turns into an asset.
 */
export function baseDockerfile(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "sandbox", "Dockerfile");
}

/**
 * The only variables a build's `docker` gets from the factory's environment:
 * where to find docker and its daemon, and nothing else, so no factory
 * secret (Claude credential, GitHub or Slack token, owner token) reaches a
 * build, whatever its Dockerfile does.
 */
const BUILD_ENV_NAMES = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY"] as const;

export interface DockerSandboxImagesOptions {
  /** FACTORY_DATA_DIR: each image's last build log is kept under `sandbox-images/` in it. */
  readonly dataDir: string;
  /** The Base image's definition. Default: the factory's own `sandbox/Dockerfile`. */
  readonly dockerfile?: string;
  /** The docker command. Default: `docker` on PATH; tests stand in a fake one. */
  readonly docker?: string;
  /** The environment `docker` is given what it needs from (BUILD_ENV_NAMES). Default: the process's. */
  readonly env?: Env;
  /** The uid:gid the agent runs as in the sandbox, built into the image as AGENT_UID and AGENT_GID. Default: the factory's own user. */
  readonly agentUser?: AgentUser;
  /** A build past this is stopped and counts as failed. Default: 20 minutes. */
  readonly timeoutMs?: number;
}

/**
 * The real SandboxImages: `docker build` with BuildKit, one build at a time,
 * each in a context folder holding only its Dockerfile, with the agent's uid
 * and gid as build args and an environment with none of the factory's
 * secrets. The Base image is `software-factory-sandbox:<hash>`, the hash of
 * its Dockerfile and the uid and gid, so an unchanged definition reuses its
 * image and a changed one builds a new one. The last build log is kept at
 * `<dataDir>/sandbox-images/base.log`.
 */
export class DockerSandboxImages implements SandboxImages {
  readonly #options: DockerSandboxImagesOptions;
  readonly #user: AgentUser;
  /** Builds (and the looks before them) one at a time. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: DockerSandboxImagesOptions) {
    this.#options = options;
    this.#user = options.agentUser ?? hostAgentUser();
  }

  /** Where each image's last build log is kept. */
  get logsDir(): string {
    return join(this.#options.dataDir, "sandbox-images");
  }

  /** The Base image's tag for the definition as it is now. */
  async baseImage(): Promise<string> {
    const dockerfile = await readFile(this.#dockerfile(), "utf8");
    const hash = createHash("sha256").update(`${dockerfile}\nAGENT_UID=${this.#user.uid}\nAGENT_GID=${this.#user.gid}\n`).digest("hex");
    return `${BASE_IMAGE_REPOSITORY}:${hash.slice(0, 12)}`;
  }

  async builtBase(): Promise<string | undefined> {
    const image = await this.baseImage();
    return (await this.#exists(image)) ? image : undefined;
  }

  ensureBase(): Promise<SandboxImageBuild> {
    return this.#serially(async () => {
      let image: string = BASE_IMAGE_REPOSITORY;
      try {
        image = await this.baseImage();
        if (await this.#exists(image)) return { ok: true, image };
        return await this.#build(image, this.#dockerfile(), "base");
      } catch (error) {
        return { ok: false, image, error: `The build couldn't start: ${error instanceof Error ? error.message : String(error)}`, logTail: "" };
      }
    });
  }

  #dockerfile(): string {
    return this.#options.dockerfile ?? baseDockerfile();
  }

  #serially<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #exists(image: string): Promise<boolean> {
    return (await this.#docker(["image", "inspect", "--format", "{{.Id}}", image], 30_000)).code === 0;
  }

  /** Builds `image` from `dockerfile` in a context folder holding only it, keeping the log as `<name>.log`. */
  async #build(image: string, dockerfile: string, name: string): Promise<SandboxImageBuild> {
    const context = await mkdtemp(join(tmpdir(), "sf-image-build-"));
    try {
      await copyFile(dockerfile, join(context, "Dockerfile"));
      const ran = await this.#docker(
        [
          "build",
          "--progress=plain",
          "-t",
          image,
          "--build-arg",
          `AGENT_UID=${this.#user.uid}`,
          "--build-arg",
          `AGENT_GID=${this.#user.gid}`,
          "-f",
          join(context, "Dockerfile"),
          context,
        ],
        this.#options.timeoutMs ?? SANDBOX_BUILD_TIMEOUT_MS,
      );
      await mkdir(this.logsDir, { recursive: true });
      await writeFile(join(this.logsDir, `${name}.log`), ran.output);
      if (ran.code === 0 && !ran.timedOut) return { ok: true, image };
      const logTail = ran.output.trimEnd().split("\n").slice(-SANDBOX_BUILD_LOG_LINES).join("\n");
      if (ran.timedOut) return { ok: false, image, error: `The build ran past its time limit (${limitWords(this.#options.timeoutMs ?? SANDBOX_BUILD_TIMEOUT_MS)}) and was stopped.`, logTail, timedOut: true };
      if (ran.spawnError !== undefined) return { ok: false, image, error: `The factory couldn't run docker: ${ran.spawnError}.`, logTail };
      return { ok: false, image, error: `docker build exited with code ${ran.code}.`, logTail };
    } finally {
      await rm(context, { recursive: true, force: true });
    }
  }

  /** Runs docker with the build environment, stdout and stderr together; killed past `timeoutMs`. */
  #docker(args: readonly string[], timeoutMs: number): Promise<{ code: number; output: string; timedOut: boolean; spawnError?: string }> {
    const env = buildEnv(this.#options.env ?? process.env);
    return new Promise((resolve) => {
      let output = "";
      let timedOut = false;
      let spawnError: string | undefined;
      const child = spawn(this.#options.docker ?? "docker", [...args], { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);
      child.on("error", (error) => (spawnError = error.message));
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, output, timedOut, ...(spawnError !== undefined && { spawnError }) });
      });
    });
  }
}

/** The build environment: only BUILD_ENV_NAMES from `env`, and BuildKit on. */
export function buildEnv(env: Env): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of BUILD_ENV_NAMES) {
    const value = env[name];
    if (value !== undefined && value !== "") kept[name] = value;
  }
  return { ...kept, DOCKER_BUILDKIT: "1" };
}

function limitWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** The real sandbox images, with their logs under FACTORY_DATA_DIR (`dataDir`). */
export function dockerSandboxImagesFromEnv(env: Env, dataDir: string): DockerSandboxImages {
  return new DockerSandboxImages({ dataDir, env });
}

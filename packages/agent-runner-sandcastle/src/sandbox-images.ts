import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASE_IMAGE_REPOSITORY,
  ONBOARDING_IMAGE_REPOSITORY,
  REPO_IMAGE_REPOSITORY,
  type PruneImagesRequest,
  type RepoImageBuildOptions,
  repoImageSlug,
  type RepoImageRequest,
  type RepoImageWarm,
  SANDBOX_BUILD_LOG_LINES,
  SANDBOX_BUILD_TIMEOUT_MS,
  type SandboxImageBuild,
  type SandboxImages,
  SANDBOX_DOCKERFILE_PATH,
  shortFormProblem,
  warmInputPath,
} from "@software-factory/foreman";
import { finishCheckHookScript } from "@software-factory/foreman/finish-check-hook-script";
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
 * Where the Base image's build context holds the finish-check hook, which its
 * Dockerfile copies to FINISH_CHECK_HOOK_PATH. No copy of it is kept with the
 * Dockerfile: each build bundles it from the Foreman's own source.
 */
export const BASE_CONTEXT_HOOK = "finish-check.mjs";

/** The finish-check hook bundled from the Foreman's source, once per process: the source doesn't change under a running factory. */
let bundledHook: string | undefined;
function bundledFinishCheckHook(): string {
  bundledHook ??= finishCheckHookScript();
  return bundledHook;
}

/**
 * What changes how node, Claude Code and the shells start that the Base image
 * leaves unset: the factory's last stage sets each back to empty, which each
 * reads as unset, before its checks run (so they run as the Base image would).
 */
export const FACTORY_RESET_ENV = ["NODE_OPTIONS", "LD_PRELOAD", "LD_AUDIT", "BASH_ENV"] as const;

/** Where the Base image records the commands the factory starts (claude, codex, node, setpriv, tini): `<name> <path> <sha256>` a line. */
export const BASE_COMMANDS_RECORD = "/opt/factory/commands";

/**
 * The factory's last stage (ADR-0018): the steps it adds after a Target
 * Repo's own `.sandcastle/Dockerfile`, so a repo can add tools but never
 * weaken the sandbox by mistake or by simple tampering. As root, it sets
 * FACTORY_RESET_ENV back to the Base image's (unset), strips every setuid
 * and setgid bit again (the build fails if one is left), and checks against
 * the Base image (mounted for that one step, never copied in) that: the
 * finish-check hook and the managed settings, and their folders, are the
 * Base image's (by hash, owner and mode); there is no `/etc/ld.so.preload`;
 * `claude`, `codex`, `node`, `setpriv` and `tini` are where PATH found them in the
 * Base image, with the same SHA-256 (its BASE_COMMANDS_RECORD); and `agent`
 * is still the factory's uid and gid. Then it ends as that user. Any of
 * these failing fails the build, as any failed build does.
 *
 * It opens with a LABEL, so a repo's last line ending in a `\` continuation
 * swallows only that, never a check.
 */
export function factoryLastStage(baseImage: string): string {
  const base = "/tmp/factory-base";
  return [
    "# --- The Software Factory's last stage (ADR-0018): added to every repo's image, so its .sandcastle/Dockerfile can't weaken the sandbox. ---",
    'LABEL software-factory.last-stage="1"',
    "USER root",
    "# What changes how node, claude and the shells start, as the base image has it: unset.",
    `ENV ${FACTORY_RESET_ENV.map((name) => `${name}=`).join(" ")}`,
    "ARG AGENT_UID",
    "ARG AGENT_GID",
    "# No setuid or setgid binaries, whatever the repo installed.",
    "RUN find / -xdev -perm /6000 -type f -exec chmod a-s {} + \\",
    '  && test -z "$(find / -xdev -perm /6000 -type f)"',
    "# The finish-check hook, the managed settings and the commands the factory starts are the base image's, and so is the user agent.",
    `RUN --mount=type=bind,from=${baseImage},source=/,target=${base} \\`,
    "  sig() { stat -c '%F %u:%g %a' \"$1\" && if [ -f \"$1\" ]; then sha256sum < \"$1\"; fi; }; \\",
    "  for path in /opt/factory /opt/factory/finish-check.mjs /etc/claude-code /etc/claude-code/managed-settings.json; do \\",
    `    if [ "$(sig "$path" 2>&1)" != "$(sig "${base}$path")" ]; then \\`,
    '      echo "The factory\'s last stage: $path is not the sandbox base image\'s (its contents, owner or mode differ). A repo\'s .sandcastle/Dockerfile may not change the finish-check hook or the managed settings." >&2; exit 1; \\',
    "    fi; \\",
    "  done; \\",
    "  test ! -e /etc/ld.so.preload \\",
    '  || { echo "The factory\'s last stage: /etc/ld.so.preload exists, and the sandbox base image has none. A repo\'s .sandcastle/Dockerfile may not preload a library into every command." >&2; exit 1; }; \\',
    `  test -f ${base}${BASE_COMMANDS_RECORD} \\`,
    `  || { echo "The factory's last stage: the sandbox base image has no record of the commands the factory starts (${BASE_COMMANDS_RECORD})." >&2; exit 1; }; \\`,
    "  while read -r name path sum; do \\",
    '    if [ "$(command -v "$name")" = "$path" ] && [ "$(sha256sum < "$path" | cut -d \' \' -f 1)" = "$sum" ]; then continue; fi; \\',
    '    echo "The factory\'s last stage: $name is not the sandbox base image\'s (PATH finds $(command -v "$name" || echo nothing), the base image runs $path, or its contents differ). A repo\'s .sandcastle/Dockerfile may not replace it or put another first on PATH." >&2; exit 1; \\',
    `  done < ${base}${BASE_COMMANDS_RECORD}; \\`,
    '  test "$(id -u agent):$(id -g agent)" = "$AGENT_UID:$AGENT_GID" \\',
    '  || { echo "The factory\'s last stage: the user agent is not uid $AGENT_UID, gid $AGENT_GID, as in the sandbox base image. A repo\'s .sandcastle/Dockerfile may not change it." >&2; exit 1; }',
    "USER ${AGENT_UID}:${AGENT_GID}",
    "",
  ].join("\n");
}

/**
 * The factory's first line of every Repo image's Dockerfile: the syntax
 * BuildKit reads it with, then a blank line, after which no comment is read
 * as a parser directive (a repo's own directive is refused, `shortFormProblem`).
 */
export const FACTORY_SYNTAX_LINE = "# syntax=docker/dockerfile:1";

/** What a Target Repo's image is built from: the factory's syntax line, its own Dockerfile, then the factory's last stage on lines of their own. */
export function withFactoryLastStage(dockerfile: string, baseImage: string): string {
  return `${FACTORY_SYNTAX_LINE}\n\n${dockerfile.trimEnd()}\n\n${factoryLastStage(baseImage)}`;
}

/** Where a Warm step's inputs are copied, at their repo paths, and where its script runs: outside any worktree, owned by agent. */
export const WARM_DIR = "/home/agent/warm";

/**
 * The Run Recipe's Warm step (spec #175, change 6), added after a repo's own
 * Dockerfile (its toolchain) and before the factory's last stage, which so
 * checks what Warm did too. It copies in only the Warm inputs (the context's
 * `warm-inputs/`, so the layers before it stay cached until an input
 * changes), and runs the script (the context's `warm.sh`, bind-mounted for
 * the one step, never copied in) with `sh -e` in WARM_DIR as the agent user.
 * It opens with a LABEL, so a repo's last line ending in a `\` continuation
 * swallows only that.
 */
export function warmStage(): string {
  return [
    "# --- The Run Recipe's Warm step: its inputs copied in, its script run as agent (spec #175, change 6). ---",
    'LABEL software-factory.warm="1"',
    "ARG AGENT_UID",
    "ARG AGENT_GID",
    `COPY --chown=\${AGENT_UID}:\${AGENT_GID} warm-inputs/ ${WARM_DIR}/`,
    "USER ${AGENT_UID}:${AGENT_GID}",
    `RUN --mount=type=bind,source=warm.sh,target=/tmp/factory-warm.sh cd ${WARM_DIR} && sh -e /tmp/factory-warm.sh`,
    "",
  ].join("\n");
}

/** What a Target Repo's image is built from with a Warm step: its Dockerfile, the Warm step, then the factory's last stage. */
export function withWarmStage(dockerfile: string, baseImage: string, warm: RepoImageWarm | undefined): string {
  return withFactoryLastStage(warm === undefined ? dockerfile : `${dockerfile.trimEnd()}\n\n${warmStage()}`, baseImage);
}

/** A Warm step's part of a Repo image's hash: its script and a SHA-256 of its inputs' paths and contents. */
function warmKey(warm: RepoImageWarm): string {
  const inputs = createHash("sha256");
  for (const input of [...warm.inputs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    inputs.update(`${input.path}\0${createHash("sha256").update(input.content).digest("hex")}\0`);
  }
  return `WARM_SCRIPT=${createHash("sha256").update(warm.script).digest("hex")}\nWARM_INPUTS=${inputs.digest("hex")}\n`;
}

/** Why a Warm step can't be built (an input outside the repo), or undefined. */
function warmProblem(warm: RepoImageWarm | undefined): string | undefined {
  const outside = warm?.inputs.find((input) => warmInputPath(input.path) !== input.path);
  return outside === undefined ? undefined : `Its Run Recipe's Warm input ${outside.path} isn't a path inside the repo.`;
}

/**
 * The only variables a build's `docker` gets from the factory's environment:
 * where to find docker and its daemon, and nothing else, so no factory
 * secret (Claude credential, GitHub or Slack token, owner token) reaches a
 * build, whatever its Dockerfile does.
 */
const BUILD_ENV_NAMES = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY"] as const;

/** How long docker's output may stay open once docker itself has ended: a process it started can hold it for ever. */
const OUTPUT_GRACE_MS = 2_000;

/** The Docker repositories a factory tags its images in. Cleaning up touches no others. */
export interface SandboxImageRepositories {
  /** The Base image's: `<base>:<hash>`. */
  readonly base: string;
  /** Repo images': `<repo>:<owner>-<name>-<hash>`. */
  readonly repo: string;
  /** Onboarding's proofs': `<onboarding>:<owner>-<name>-<hash>`. */
  readonly onboarding: string;
}

const FACTORY_IMAGE_REPOSITORIES: SandboxImageRepositories = { base: BASE_IMAGE_REPOSITORY, repo: REPO_IMAGE_REPOSITORY, onboarding: ONBOARDING_IMAGE_REPOSITORY };

/**
 * A Benchmark's own, so its clean-up never removes an image the live factory
 * keeps, nor the live factory's one of the Benchmark's. The same definition
 * still builds in moments: Docker's layer cache is shared.
 */
export const BENCHMARK_IMAGE_REPOSITORIES: SandboxImageRepositories = {
  base: "software-factory-benchmark",
  repo: "sandcastle-benchmark",
  onboarding: "sandcastle-benchmark-onboarding",
};

export interface DockerSandboxImagesOptions {
  /** FACTORY_DATA_DIR: each image's last build log is kept under `sandbox-images/` in it. */
  readonly dataDir: string;
  /** Where its images are tagged. Default: the live factory's repositories. */
  readonly repositories?: SandboxImageRepositories;
  /** The Base image's definition. Default: the factory's own `sandbox/Dockerfile`. */
  readonly dockerfile?: string;
  /** The finish-check hook the Base image's build context gets. Default: bundled from the Foreman's source (`finishCheckHookScript`). */
  readonly finishCheckHook?: () => string;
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
 * and gid as build args, an environment with none of the factory's secrets
 * and no Docker login helper (`dockerConfigWithoutHelpers`). The Base image is `software-factory-sandbox:<hash>`, the hash of
 * its Dockerfile and the uid and gid, so an unchanged definition reuses its
 * image and a changed one builds a new one. A Target Repo's image is
 * `sandcastle:<owner>-<name>-<hash>`, the hash of its Dockerfile and the Base
 * image's id, built with `--build-arg FACTORY_BASE_IMAGE=<base tag>`. The
 * last build log is kept at `<dataDir>/sandbox-images/base.log`, and each
 * repo's at `<owner>-<name>.log` beside it (`repoLogPath`). Old images are
 * removed by tag (`pruneImages`), never one a container still uses.
 */
export class DockerSandboxImages implements SandboxImages {
  readonly #options: DockerSandboxImagesOptions;
  readonly #user: AgentUser;
  readonly #repositories: SandboxImageRepositories;
  /** Builds (and the looks before them) one at a time. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: DockerSandboxImagesOptions) {
    this.#options = options;
    this.#user = options.agentUser ?? hostAgentUser();
    this.#repositories = options.repositories ?? FACTORY_IMAGE_REPOSITORIES;
  }

  /** Where each image's last build log is kept. */
  get logsDir(): string {
    return join(this.#options.dataDir, "sandbox-images");
  }

  /** The Base image's tag for the definition as it is now: its Dockerfile, the finish-check hook it copies in, and the agent's uid and gid. */
  async baseImage(): Promise<string> {
    const dockerfile = await readFile(this.#dockerfile(), "utf8");
    const hook = createHash("sha256").update(this.#finishCheckHook()).digest("hex");
    const hash = createHash("sha256").update(`${dockerfile}\nAGENT_UID=${this.#user.uid}\nAGENT_GID=${this.#user.gid}\nFINISH_CHECK_HOOK=${hook}\n`).digest("hex");
    return `${this.#repositories.base}:${hash.slice(0, 12)}`;
  }

  async builtBase(): Promise<string | undefined> {
    const image = await this.baseImage();
    return (await this.#exists(image)) ? image : undefined;
  }

  ensureBase(): Promise<SandboxImageBuild> {
    return this.#serially(async () => {
      let image: string = this.#repositories.base;
      try {
        image = await this.baseImage();
        if (await this.#exists(image)) return { ok: true, image };
        return await this.#build(image, await readFile(this.#dockerfile(), "utf8"), "base", [], [{ path: BASE_CONTEXT_HOOK, content: this.#finishCheckHook() }]);
      } catch (error) {
        return { ok: false, image, error: couldNotStart(error), logTail: "", notStarted: true };
      }
    });
  }

  /** Where the repo's last image build log is kept. */
  repoLogPath(targetRepo: string): string {
    return join(this.logsDir, `${repoImageSlug(targetRepo)}.log`);
  }

  /**
   * The repo's image tag for this Dockerfile on the Base image as it is now
   * (its id, so a Base image built again is a new tag), or undefined when the
   * Base image isn't there.
   */
  async repoImage(request: RepoImageRequest, options: RepoImageBuildOptions = {}): Promise<string | undefined> {
    const baseId = await this.#imageId(request.baseImage);
    if (baseId === undefined) return undefined;
    // What is built, the factory's last stage too, so a change to that stage rebuilds every repo's image.
    // A Rebuild's revision too, so the rebuilt image is a new tag and the one a waiting Run still uses stays.
    const revision = request.revision === undefined ? "" : `REVISION=${request.revision}\n`;
    // A Warm step's script and inputs too, so a lockfile or migration change rebuilds it; none leaves the hash as it was.
    const warm = request.warm === undefined ? "" : warmKey(request.warm);
    const hash = createHash("sha256")
      .update(`${withWarmStage(request.dockerfile, request.baseImage, request.warm)}\nFACTORY_BASE_IMAGE=${baseId}\nAGENT_UID=${this.#user.uid}\nAGENT_GID=${this.#user.gid}\n${revision}${warm}`)
      .digest("hex");
    return `${options.onboarding ? this.#repositories.onboarding : this.#repositories.repo}:${repoImageSlug(request.targetRepo)}-${hash.slice(0, 12)}`;
  }

  async builtRepo(request: RepoImageRequest): Promise<string | undefined> {
    const image = await this.repoImage(request);
    return image !== undefined && (await this.#exists(image)) ? image : undefined;
  }

  ensureRepo(request: RepoImageRequest, options: RepoImageBuildOptions = {}): Promise<SandboxImageBuild> {
    return this.#serially(async () => {
      let image = `${options.onboarding ? this.#repositories.onboarding : this.#repositories.repo}:${repoImageSlug(request.targetRepo)}`;
      const problem = shortFormProblem(request.dockerfile);
      if (problem !== undefined) return { ok: false, image, error: `Its ${SANDBOX_DOCKERFILE_PATH} isn't in the short form: ${problem}.`, logTail: "" };
      const warmRefused = warmProblem(request.warm);
      if (warmRefused !== undefined) return { ok: false, image, error: warmRefused, logTail: "" };
      try {
        const tag = await this.repoImage(request, options);
        if (tag === undefined) return { ok: false, image, error: `The sandbox base image ${request.baseImage} isn't there to build on.`, logTail: "", notStarted: true };
        image = tag;
        if (!options.rebuild && (await this.#exists(image))) return { ok: true, image };
        const log = options.onboarding ? join("onboarding", repoImageSlug(request.targetRepo)) : repoImageSlug(request.targetRepo);
        return await this.#build(
          image,
          withWarmStage(request.dockerfile, request.baseImage, request.warm),
          log,
          ["--build-arg", `FACTORY_BASE_IMAGE=${request.baseImage}`, ...(options.rebuild ? ["--no-cache"] : [])],
          request.warm === undefined ? [] : [{ path: "warm.sh", content: `${request.warm.script.trimEnd()}\n` }, ...request.warm.inputs.map((input) => ({ path: `warm-inputs/${input.path}`, content: input.content }))],
          request.warm !== undefined,
        );
      } catch (error) {
        return { ok: false, image, error: couldNotStart(error), logTail: "", notStarted: true };
      }
    });
  }

  /**
   * Removes the Base image's tags (`software-factory-sandbox:<hash>`) or the
   * repo's (`sandcastle:<owner>-<name>-<hash>`), all but `keep` and `inUse`,
   * through the build queue. Tags of another shape (`:latest`, another
   * repo's) stay, and so does an image a container still uses: docker
   * refuses, which is logged.
   */
  pruneImages(request: PruneImagesRequest): Promise<void> {
    return this.#serially(async () => {
      const repository = request.targetRepo === undefined ? this.#repositories.base : this.#repositories.repo;
      const ours = request.targetRepo === undefined ? /^[0-9a-f]{12}$/ : new RegExp(`^${escapeRegExp(repoImageSlug(request.targetRepo))}-[0-9a-f]{12}$`);
      try {
        const listed = await this.#docker(["image", "ls", "--format", "{{.Repository}}:{{.Tag}}", repository], 30_000);
        if (listed.code !== 0) {
          console.error(`Couldn't list the old sandbox images to remove: ${listed.output.trim()}`);
          return;
        }
        for (const image of new Set(listed.output.split("\n").map((line) => line.trim()))) {
          if (!image.startsWith(`${repository}:`) || !ours.test(image.slice(repository.length + 1))) continue;
          if (request.keep.includes(image) || request.inUse?.includes(image)) continue;
          await this.#remove(image);
        }
      } catch (error) {
        console.error("Couldn't remove the old sandbox images", error);
      }
    });
  }

  /** The last build log of the repo's image (none: the Base image's), or undefined when none was kept. */
  async buildLog(targetRepo?: string): Promise<string | undefined> {
    try {
      return await readFile(targetRepo === undefined ? join(this.logsDir, "base.log") : this.repoLogPath(targetRepo), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  /** Removes an image the factory built (Onboarding's proof, once checked), through the build queue; never rejects. */
  removeImage(image: string): Promise<void> {
    return this.#serially(async () => {
      try {
        await this.#remove(image);
      } catch (error) {
        console.error(`Couldn't remove the sandbox image ${image}`, error);
      }
    });
  }

  /** Removes an image (a tag, or an id), saying so in the log when docker won't. */
  async #remove(image: string): Promise<void> {
    const removed = await this.#docker(["image", "rm", image], 60_000);
    if (removed.code !== 0) console.error(`Couldn't remove the old sandbox image ${image}: ${removed.output.trim()}`);
  }

  #dockerfile(): string {
    return this.#options.dockerfile ?? baseDockerfile();
  }

  #finishCheckHook(): string {
    return this.#options.finishCheckHook?.() ?? bundledFinishCheckHook();
  }

  #serially<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #exists(image: string): Promise<boolean> {
    return (await this.#imageId(image)) !== undefined;
  }

  /** The image's id (`sha256:…`), or undefined when there is no such image. */
  async #imageId(image: string): Promise<string | undefined> {
    const ran = await this.#docker(["image", "inspect", "--format", "{{.Id}}", image], 30_000);
    const id = ran.output.trim();
    return ran.code === 0 && id !== "" ? id : undefined;
  }

  /**
   * Builds `image` from the Dockerfile text `dockerfile` in a context folder
   * holding only it and `files` (a Warm step's script and inputs, at their
   * context paths; `warmInputs` makes `warm-inputs/` even with none), with
   * `buildArgs` after the agent's uid and gid, keeping the log as `<name>.log`.
   */
  async #build(
    image: string,
    dockerfile: string,
    name: string,
    buildArgs: readonly string[] = [],
    files: readonly { readonly path: string; readonly content: string }[] = [],
    warmInputs = false,
  ): Promise<SandboxImageBuild> {
    const context = await mkdtemp(join(tmpdir(), "sf-image-build-"));
    let dockerConfig: string | undefined;
    try {
      dockerConfig = await dockerConfigWithoutHelpers(this.#options.env ?? process.env);
      await writeFile(join(context, "Dockerfile"), dockerfile);
      if (warmInputs) await mkdir(join(context, "warm-inputs"));
      for (const file of files) {
        await mkdir(dirname(join(context, file.path)), { recursive: true });
        await writeFile(join(context, file.path), file.content);
      }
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
          ...buildArgs,
          "-f",
          join(context, "Dockerfile"),
          context,
        ],
        this.#options.timeoutMs ?? SANDBOX_BUILD_TIMEOUT_MS,
        { DOCKER_CONFIG: dockerConfig },
      );
      const log = join(this.logsDir, `${name}.log`);
      await mkdir(dirname(log), { recursive: true });
      await writeFile(log, ran.output);
      if (ran.code === 0 && !ran.timedOut) return { ok: true, image };
      const logTail = ran.output.trimEnd().split("\n").slice(-SANDBOX_BUILD_LOG_LINES).join("\n");
      if (ran.timedOut) return { ok: false, image, error: `The build ran past its time limit (${limitWords(this.#options.timeoutMs ?? SANDBOX_BUILD_TIMEOUT_MS)}) and was stopped.`, logTail, timedOut: true };
      if (ran.spawnError !== undefined) return { ok: false, image, error: `The factory couldn't run docker: ${ran.spawnError}.`, logTail, notStarted: true };
      return { ok: false, image, error: `docker build exited with code ${ran.code}.`, logTail };
    } finally {
      await rm(context, { recursive: true, force: true });
      if (dockerConfig !== undefined) await rm(dockerConfig, { recursive: true, force: true });
    }
  }

  /**
   * Runs docker with the build environment (and `extraEnv`), stdout and stderr
   * together; killed past `timeoutMs`. It is over when docker ends, even if a
   * process docker started still holds its output open.
   */
  #docker(args: readonly string[], timeoutMs: number, extraEnv: Readonly<Record<string, string>> = {}): Promise<{ code: number; output: string; timedOut: boolean; spawnError?: string }> {
    const env = { ...buildEnv(this.#options.env ?? process.env), ...extraEnv };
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
      let grace: NodeJS.Timeout | undefined;
      child.on("exit", () => {
        clearTimeout(timer);
        // Letting go of the output is what makes "close" come.
        grace = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }, OUTPUT_GRACE_MS);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        clearTimeout(grace);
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

/**
 * A throwaway Docker config folder for one build: the owner's (`DOCKER_CONFIG`,
 * else `~/.docker`) without its login helpers (`credsStore`, `credHelpers`).
 * Docker asks a helper even for a public image, and on a Mac the helper reads
 * the Keychain, so it never answers while the screen is locked. The rest stays
 * as the owner has it: the settings, a login written in config.json itself,
 * and links to the folder's other entries (contexts, the buildx plugin). The
 * caller removes it.
 */
async function dockerConfigWithoutHelpers(env: Env): Promise<string> {
  const owners = env.DOCKER_CONFIG || join(env.HOME || homedir(), ".docker");
  const { credsStore: _store, credHelpers: _helpers, auths, ...settings } = await dockerSettings(join(owners, "config.json"));
  // With no login at all, docker picks the Mac's Keychain helper by itself, so there is always one, if an empty one.
  const logins = isRecord(auths) && Object.keys(auths).length > 0 ? auths : { "https://index.docker.io/v1/": {} };
  const dir = await mkdtemp(join(tmpdir(), "sf-docker-config-"));
  try {
    await writeFile(join(dir, "config.json"), JSON.stringify({ ...settings, auths: logins }), { mode: 0o600 });
    for (const name of await readdir(owners).catch(() => [])) {
      if (name !== "config.json") await symlink(join(owners, name), join(dir, name));
    }
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** What a Docker config.json holds; nothing when it isn't there or can't be read, as docker takes it. */
async function dockerSettings(path: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function couldNotStart(error: unknown): string {
  return `The build couldn't start: ${error instanceof Error ? error.message : String(error)}`;
}

function limitWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** The real sandbox images, with their logs under FACTORY_DATA_DIR (`dataDir`). */
export function dockerSandboxImagesFromEnv(env: Env, dataDir: string): DockerSandboxImages {
  return new DockerSandboxImages({ dataDir, env });
}

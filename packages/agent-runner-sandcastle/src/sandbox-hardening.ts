import { realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { SandboxProvider } from "@ai-hero/sandcastle";
import type { DockerOptions } from "@ai-hero/sandcastle/sandboxes/docker";
import { SandboxRefused } from "./sandbox.ts";

/**
 * What no sandbox may ever mount, nor any folder that holds it: the owner's
 * credentials and the Docker socket (which would hand the agent the host).
 * Paths in the home folder are relative to it.
 */
const FORBIDDEN_IN_HOME = [
  ".ssh",
  ".aws",
  ".config/gcloud",
  ".azure",
  ".kube",
  ".docker",
  ".gnupg",
  ".config/gh",
  ".netrc",
  ".git-credentials",
  ".npmrc",
  ".config/software-factory",
  ".claude",
  ".claude.json",
  "Library/Keychains",
] as const;
const DOCKER_SOCKETS = ["/var/run/docker.sock", "/run/docker.sock"] as const;

/**
 * Why mounting `hostPath` would expose something no sandbox may see, or
 * undefined when it wouldn't. The home folder itself and every folder above it
 * are refused, but not what is inside it (the factory's clones and evidence
 * folders may live there), apart from the credentials in FORBIDDEN_IN_HOME.
 */
export function forbiddenMount(hostPath: string, home: string): string | undefined {
  const path = resolve(hostPath);
  const homeDir = resolve(home);
  if (holds(path, homeDir)) return `${hostPath} is the owner's home folder or holds it`;
  for (const target of [...FORBIDDEN_IN_HOME.map((name) => join(homeDir, name)), ...DOCKER_SOCKETS]) {
    if (holds(path, target) || holds(target, path)) return `${hostPath} would expose ${target}`;
  }
  return undefined;
}

/** `folder` is `path` or a folder above it. */
function holds(folder: string, path: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/**
 * Refuses (without a retry) to mount any of `hostPaths` that `forbiddenMount`
 * refuses, as written or with its symlinks resolved.
 */
export async function refuseForbiddenMounts(hostPaths: readonly string[], home: string): Promise<void> {
  const homes = [...new Set([home, await realpath(home).catch(() => home)])];
  for (const hostPath of hostPaths) {
    const paths = [...new Set([hostPath, await realpath(hostPath).catch(() => hostPath)])];
    for (const path of paths) {
      for (const owner of homes) {
        const why = forbiddenMount(path, owner);
        if (why !== undefined) {
          throw new SandboxRefused(
            `The sandbox would mount ${hostPath}${path === hostPath ? "" : ` (${path})`}, so the Run was not started: ${why}. ` +
              "No sandbox may see the owner's home folder, credentials or the Docker socket.",
          );
        }
      }
    }
  }
}

/**
 * The provider, refusing to start a sandbox whose own mounts (Sandcastle's:
 * the worktree and the clone's git folder) `refuseForbiddenMounts` refuses.
 * The refusal is handed to `refused` too, since Sandcastle may wrap it.
 * Sandcastle 0.18.0's providers carry `create` at runtime though their public
 * type hides it.
 */
export function refusingForbiddenMounts(provider: SandboxProvider, home: string, refused: (refusal: SandboxRefused) => void): SandboxProvider {
  type Mounts = { readonly mounts?: readonly { readonly hostPath: string }[] };
  const inner = provider as unknown as { create(options: Mounts): Promise<unknown> };
  const wrapped = {
    ...provider,
    async create(createOptions: Mounts): Promise<unknown> {
      try {
        await refuseForbiddenMounts((createOptions.mounts ?? []).map((mount) => mount.hostPath), home);
      } catch (error) {
        if (error instanceof SandboxRefused) refused(error);
        throw error;
      }
      return inner.create(createOptions);
    },
  };
  return wrapped as unknown as SandboxProvider;
}

/**
 * How much of the machine one sandbox may use. Settable in the env file with
 * FACTORY_SANDBOX_PIDS_LIMIT, FACTORY_SANDBOX_MEMORY and FACTORY_SANDBOX_CPUS.
 */
export interface SandboxLimits {
  /** At most this many processes (`--pids-limit`), against fork bombs. */
  readonly pidsLimit: number;
  /** A hard memory cap with no swap on top (`--memory`, `--memory-swap`), as Docker writes it: `6g`, `512m`. */
  readonly memory: string;
  /**
   * At most this many CPUs (`--cpus`); fractions allowed. Docker refuses more than the machine (or Docker Desktop's
   * VM) has. Left out: most of what Docker has (`cpusForSandbox`).
   */
  readonly cpus?: number;
}

/** Enough for a Run's test suite plus a headless Chromium for the Verifier, with room for three Runs at once. */
export const DEFAULT_SANDBOX_LIMITS: SandboxLimits = { pidsLimit: 2048, memory: "6g" };

/** A sandbox's CPUs when nobody says how many Docker has. */
export const FALLBACK_SANDBOX_CPUS = 2;

/**
 * How many CPUs a sandbox may use when the owner sets no limit: all Docker has
 * but two, which stay free for the factory and the rest of the machine, and
 * at least two where there are two. It is a ceiling, not a share: sandboxes
 * at work together split the CPUs evenly. A tight ceiling makes test suites
 * fail that pass elsewhere, since tools such as Playwright start as many
 * workers as the machine has CPUs, whatever the ceiling.
 */
export function cpusForSandbox(dockerCpus: number | undefined): number {
  if (dockerCpus === undefined || !Number.isInteger(dockerCpus) || dockerCpus < 1) return FALLBACK_SANDBOX_CPUS;
  return Math.min(dockerCpus, Math.max(2, dockerCpus - 2));
}

/**
 * Runs the command that follows with the kernel's no_new_privs set, which it
 * and everything it starts keep: no setuid or setgid bit and no file
 * capability can raise their privileges. It stands in for Docker's
 * `--security-opt no-new-privileges`, which Sandcastle 0.18.0 can't pass, on
 * every command the factory runs in a sandbox (the agent's turn, the `local
 * tests`). `setpriv` is util-linux's, in every Debian-based image.
 */
export const NO_NEW_PRIVILEGES = "setpriv --no-new-privs --";

/**
 * A shell command, run under no_new_privs: Claude Code's one simple command
 * (as Sandcastle 0.18.0 builds it) with `setpriv` in front, anything else
 * through `sh -c`.
 */
export function withNoNewPrivileges(command: string): string {
  return command.startsWith("claude --print ") ? `${NO_NEW_PRIVILEGES} ${command}` : `${NO_NEW_PRIVILEGES} sh -c ${shellQuote(command)}`;
}

/** `text` as one single-quoted word for `sh`. */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * The limits from FACTORY_SANDBOX_PIDS_LIMIT (a whole number), FACTORY_SANDBOX_MEMORY
 * (Docker's form with a unit: `512m`, `6g`) and FACTORY_SANDBOX_CPUS (a
 * number, fractions allowed), the first two defaulting to
 * DEFAULT_SANDBOX_LIMITS and the CPUs to what Docker has (`cpusForSandbox`). A
 * value that isn't one throws, so no sandbox runs without its limit.
 */
export function sandboxLimitsFromEnv(env: Readonly<Record<string, string | undefined>>): SandboxLimits {
  const read = <T, F = T>(name: string, fallback: F, parse: (value: string) => T | undefined, form: string): T | F => {
    const value = env[name]?.trim();
    if (value === undefined || value === "") return fallback;
    const parsed = parse(value);
    if (parsed === undefined) throw new Error(`${name}=${JSON.stringify(value)} is not ${form}`);
    return parsed;
  };
  const cpus = read("FACTORY_SANDBOX_CPUS", undefined, (value) => (/^\d+(\.\d+)?$/.test(value) && Number(value) > 0 ? Number(value) : undefined), "a number of CPUs above 0, such as 2 or 1.5");
  return {
    pidsLimit: read("FACTORY_SANDBOX_PIDS_LIMIT", DEFAULT_SANDBOX_LIMITS.pidsLimit, (value) => (/^[1-9]\d*$/.test(value) ? Number(value) : undefined), "a whole number of processes above 0"),
    memory: read(
      "FACTORY_SANDBOX_MEMORY",
      DEFAULT_SANDBOX_LIMITS.memory,
      (value) => (/^[1-9]\d*[kmg]$/i.test(value) ? value.toLowerCase() : undefined),
      "an amount of memory with a unit, such as 512m or 6g",
    ),
    ...(cpus !== undefined && { cpus }),
  };
}

/** The host user the agent runs as inside the sandbox. The Base image's `agent` user is built with the same uid:gid (DockerSandboxImages). */
export interface AgentUser {
  readonly uid: number;
  readonly gid: number;
}

/** The factory's own user, as Sandcastle would pick it, which must not be root. */
export function hostAgentUser(): AgentUser {
  return { uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 };
}

/**
 * The Docker options of every sandbox the runner starts, on top of its image
 * and mounts: no capabilities, the limits, and a non-root user. Sandcastle
 * 0.18.0 has options for these; `--security-opt no-new-privileges` and
 * `--init` it has not, so `noNewPrivileges` wraps each command and the image
 * runs tini as PID 1 instead (see the README's "Sandbox hardening").
 */
export function hardenedDockerOptions(limits: SandboxLimits & { readonly cpus: number }, user: AgentUser): DockerOptions {
  if (user.uid === 0) {
    throw new SandboxRefused(
      "The factory runs as root, so its agents would run as root in their sandboxes: the Run was not started. Run the factory as a normal user.",
    );
  }
  return {
    // Every capability is dropped and none is added back: the agent runs as a non-root user, which has none anyway,
    // and nothing a Run starts (Claude Code, git, gh, a Target Repo's tests, Playwright's Chromium, which Playwright
    // starts without its setuid sandbox) needs one. Sandcastle 0.18.0 has no --cap-add; adding one back would need it,
    // and a comment here saying which Run needs it and why.
    capDrop: ["ALL"],
    pidsLimit: limits.pidsLimit,
    memory: limits.memory,
    cpus: limits.cpus,
    containerUid: user.uid,
    containerGid: user.gid,
  };
}

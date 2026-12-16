import { agentModeNotice, AGENT_MODES, sandboxImageProblem, type AgentMode, type Foreman, type RunningAgentMode } from "@software-factory/foreman";
import { execFile } from "node:child_process";

/**
 * Factory settings → Agents' server side (README "Agents"): the agent mode is
 * saved as a Setting (UpdateSettings, SettingsChanged, the checkpoint) and
 * takes effect at the next start. Switching to real agents first checks what
 * it can (Docker, the sandbox base image, a Claude credential) and saves only
 * when all pass, or when the owner saves anyway. The sandbox image is no
 * Setting (ADR-0018): the factory builds its base image itself when real
 * agents start, so a base image not built yet is no reason to wait; only
 * FACTORY_SANDBOX_IMAGE, which the env file sets, must be on this Mac. A
 * mode the env file sets can't be changed here. Restart now works only under
 * the always-on service, where launchd starts the factory again after it exits.
 */

/** What the factory asks Docker. The real one runs the docker CLI; tests and e2e use FakeDocker. */
export interface DockerProbe {
  /** Whether the Docker daemon answers. */
  reachable(): Promise<boolean>;
  /** Whether the image is built (or pulled) on this Mac. */
  hasImage(image: string): Promise<boolean>;
}

/** The always-on service, as the server sees it from inside. */
export interface ServiceController {
  /** Whether this server runs under the LaunchAgent, which starts it again whenever it exits. */
  readonly underService: boolean;
  /** Exits the server, for launchd to start it again. */
  restart(): void;
}

export type PrerequisiteId = "docker" | "image" | "claude";

/** One thing real agents need, checked, in words. */
export interface Prerequisite {
  readonly id: PrerequisiteId;
  readonly ok: boolean;
  readonly message: string;
}

type Refusal = { readonly ok: false; readonly status: 400 | 409; readonly error: string; readonly prerequisites?: readonly Prerequisite[] };

export type AgentModeCheck = { readonly ok: true; readonly ready: boolean; readonly prerequisites: readonly Prerequisite[] } | Refusal;
export type AgentModeResult = { readonly ok: true; readonly message: string } | Refusal;

export interface AgentModeChangesOptions {
  readonly foreman: Foreman;
  readonly docker: DockerProbe;
  readonly service: ServiceController;
  /** What the factory settled at start. */
  readonly running: () => RunningAgentMode;
  /** The sandbox base image's tag for the factory's definition as it is now (`software-factory-sandbox:<hash>`). */
  readonly baseImage: () => Promise<string>;
  /** Whether the coding agents have a Claude credential now: the env file's, else the Claude for the factory card's. */
  readonly hasClaudeCredential: () => boolean;
}

export function createAgentModeChanges(options: AgentModeChangesOptions) {
  const { foreman, docker, service, running, baseImage, hasClaudeCredential } = options;

  /** Whether the sandbox image real agents would use is there: FACTORY_SANDBOX_IMAGE must be; the base image the factory builds. */
  async function imagePrerequisite(dockerRuns: boolean): Promise<Prerequisite> {
    const override = running().imageOverride;
    if (override !== undefined) {
      const there = dockerRuns && (await docker.hasImage(override).catch(() => false));
      return {
        id: "image",
        ok: there,
        message: !dockerRuns
          ? `Can't look for the sandbox image ${override} (FACTORY_SANDBOX_IMAGE) until Docker is running.`
          : there
            ? `The sandbox image ${override} (FACTORY_SANDBOX_IMAGE) is on this Mac.`
            : `The sandbox image ${override} (FACTORY_SANDBOX_IMAGE) isn't on this Mac. Build or pull it, or remove FACTORY_SANDBOX_IMAGE.`,
      };
    }
    if (!dockerRuns) return { id: "image", ok: false, message: "The factory builds its sandbox base image once Docker is running." };
    const base = await baseImage();
    const built = await docker.hasImage(base).catch(() => false);
    return {
      id: "image",
      ok: true,
      message: built
        ? `The sandbox base image ${base} is built.`
        : `The factory builds its sandbox base image ${base} when real agents start; Runs wait for it (a few minutes the first time).`,
    };
  }

  async function prerequisites(): Promise<readonly Prerequisite[]> {
    const dockerRuns = await docker.reachable().catch(() => false);
    const credential = hasClaudeCredential();
    return [
      { id: "docker", ok: dockerRuns, message: dockerRuns ? "Docker is running." : "Docker isn't running. Start Docker Desktop." },
      await imagePrerequisite(dockerRuns),
      {
        id: "claude",
        ok: credential,
        message: credential
          ? "There is a Claude credential."
          : "There's no Claude credential. Paste an API key on Factory settings → Claude for the factory, or set ANTHROPIC_API_KEY in the env file.",
      },
    ];
  }

  return {
    /** What real agents need, checked now. */
    async check(): Promise<AgentModeCheck> {
      const checked = await prerequisites();
      return { ok: true, ready: checked.every((prerequisite) => prerequisite.ok), prerequisites: checked };
    },

    /** Saves the agent mode, from the next start. Switching to real agents checks first unless `override`. */
    async save({ agentMode, override }: { agentMode?: unknown; override?: unknown }): Promise<AgentModeResult> {
      if (agentMode === undefined) return { ok: false, status: 400, error: "Say which agent mode to save." };
      if (!(AGENT_MODES as readonly unknown[]).includes(agentMode)) {
        return { ok: false, status: 400, error: "The agent mode is either pretend or real." };
      }
      const now = running();
      if (now.sources.mode === "env") {
        return { ok: false, status: 409, error: "The agent mode is set in the env file (FACTORY_AGENT_RUNNER). Change it there." };
      }
      if (agentMode === "real" && foreman.settings().agentMode !== "real" && override !== true) {
        const checked = await prerequisites();
        const missing = checked.filter((prerequisite) => !prerequisite.ok);
        if (missing.length > 0) {
          return { ok: false, status: 409, error: `Real agents aren't ready: ${missing.map((prerequisite) => prerequisite.message).join(" ")}`, prerequisites: checked };
        }
      }
      const result = await foreman.execute({ type: "UpdateSettings", settings: { agentMode: agentMode as AgentMode }, from: "ui" });
      if (!result.ok) return { ok: false, status: 400, error: result.error };
      const notice = agentModeNotice({ running: now, saved: foreman.settings(), underService: service.underService });
      return { ok: true, message: notice?.kind === "restart" ? `Saved. ${notice.title}.` : "Saved." };
    },

    /** Restarts the factory under the always-on service; refused otherwise. */
    restart(): AgentModeResult {
      if (!service.underService) {
        return {
          ok: false,
          status: 409,
          error: "The factory isn't running as the always-on service, so it can't restart itself. Stop it and start it again the way you started it.",
        };
      }
      service.restart();
      return { ok: true, message: "Restarting. The factory is back in about 10 seconds." };
    },
  };
}

export type AgentModeChanges = ReturnType<typeof createAgentModeChanges>;

/** A Docker that answers from a list, for tests and e2e (FACTORY_FAKE_DOCKER): never the docker CLI. */
export class FakeDocker implements DockerProbe {
  readonly #reachable: boolean;
  readonly #images: readonly string[] | "any";
  /** Every image it was asked about. */
  readonly inspected: string[] = [];

  /** `images` are the ones built, or "any" for every name. */
  constructor(options: { readonly reachable: boolean; readonly images: readonly string[] | "any" }) {
    this.#reachable = options.reachable;
    this.#images = options.images;
  }

  async reachable(): Promise<boolean> {
    return this.#reachable;
  }

  async hasImage(image: string): Promise<boolean> {
    this.inspected.push(image);
    return this.#reachable && (this.#images === "any" || this.#images.includes(image));
  }
}

/**
 * The Docker to ask: the docker CLI, or with FACTORY_FAKE_DOCKER a fake that
 * is `unreachable`, running with `no-image`, or `ready` with every image.
 */
export function dockerFromEnv(env: Readonly<Record<string, string | undefined>>): DockerProbe {
  switch (env.FACTORY_FAKE_DOCKER?.trim()) {
    case "unreachable":
      return new FakeDocker({ reachable: false, images: [] });
    case "no-image":
      return new FakeDocker({ reachable: true, images: [] });
    case "ready":
      return new FakeDocker({ reachable: true, images: "any" });
    default:
      return new CliDocker();
  }
}

/** The docker CLI on PATH, each question with a time limit. Asked only when the owner switches to real agents. */
export class CliDocker implements DockerProbe {
  async reachable(): Promise<boolean> {
    return succeeds(["info", "--format", "{{.ServerVersion}}"]);
  }

  async hasImage(image: string): Promise<boolean> {
    // The name was checked (sandboxImageProblem): it can't start with a dash, so it is never an option.
    if (sandboxImageProblem(image) !== undefined) return false;
    return succeeds(["image", "inspect", "--format", "{{.Id}}", image]);
  }
}

function succeeds(args: readonly string[]): Promise<boolean> {
  return new Promise((done) => {
    execFile("docker", args, { timeout: 10_000 }, (error) => done(error === null));
  });
}

/** A service controller that only counts restarts, for tests and e2e (FACTORY_FAKE_SERVICE=1). */
export class FakeServiceController implements ServiceController {
  readonly underService: boolean;
  restarts = 0;

  constructor(options: { readonly underService: boolean }) {
    this.underService = options.underService;
  }

  restart(): void {
    this.restarts += 1;
  }
}

/** The service controller: launchd's, or with FACTORY_FAKE_SERVICE=1 a fake that runs "as the service" and only counts restarts. */
export function serviceControllerFromEnv(env: Readonly<Record<string, string | undefined>>): ServiceController {
  return env.FACTORY_FAKE_SERVICE === "1" ? new FakeServiceController({ underService: true }) : new LaunchdServiceController(env);
}

/** The LaunchAgent's label (packages/service). */
export const SERVICE_LABEL = "local.software-factory";

/**
 * Whether this server runs under the LaunchAgent: its plist sets
 * FACTORY_SERVICE_LABEL, and launchd names the job in XPC_SERVICE_NAME
 * (which covers services installed before the plist set it).
 */
export function isUnderService(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.FACTORY_SERVICE_LABEL === SERVICE_LABEL || env.XPC_SERVICE_NAME === SERVICE_LABEL;
}

/**
 * The always-on service from inside: Restart now ends this process the way
 * `launchctl kickstart -k` does (SIGTERM), a moment after the reply is sent,
 * and launchd (KeepAlive) starts it again within its 10-second throttle.
 */
export class LaunchdServiceController implements ServiceController {
  readonly underService: boolean;

  constructor(env: Readonly<Record<string, string | undefined>>) {
    this.underService = isUnderService(env);
  }

  restart(): void {
    if (!this.underService) return;
    console.log("software-factory: restarting at the owner's request (Factory settings → Agents); launchd starts it again.");
    setTimeout(() => process.kill(process.pid, "SIGTERM"), 500).unref();
  }
}

/**
 * The code the factory exits with to restart once a drain finds nothing at
 * work (Factory settings → Restart when idle, `npm run restart:drain`).
 * The LaunchAgent's `KeepAlive` is `true`, so launchd starts the factory
 * again whatever the code; a non-zero one (EX_TEMPFAIL) would also restart
 * under `KeepAlive: { SuccessfulExit: false }`, and says in the log that the
 * exit was meant.
 */
export const RESTART_EXIT_CODE = 75;

/**
 * The exit the Foreman calls once a drain finds nothing at work: under the
 * service, `exit(RESTART_EXIT_CODE)` a moment later, so the reply that set it
 * off is sent first. Undefined outside the service, where nothing would start
 * the factory again, so the Foreman refuses a drain. With
 * FACTORY_FAKE_SERVICE=1 (e2e) it only says so in the log.
 */
export function drainExitFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  exit: (code: number) => void = (code) => process.exit(code),
): (() => void) | undefined {
  if (env.FACTORY_FAKE_SERVICE === "1") {
    return () => console.log("software-factory: the drain is done; FACTORY_FAKE_SERVICE is set, so nothing exits.");
  }
  if (!isUnderService(env)) return undefined;
  return () => {
    console.log(`software-factory: restarting when idle: nothing is at work, so it exits (${RESTART_EXIT_CODE}) and launchd starts it again.`);
    setTimeout(() => exit(RESTART_EXIT_CODE), 500).unref();
  };
}

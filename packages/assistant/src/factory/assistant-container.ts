import { execFile, spawn, type ChildProcess } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { GATEWAY_CONTAINER_HOST, GATEWAY_CONTAINER_PORT } from "../gateway-protocol.ts";
import { ZONE_CODE_LABEL } from "./zone-code.ts";

/**
 * The Assistant in a Docker container (ADR-0004, amendment): a flaw in the
 * Agent SDK or Claude Code that gave it a shell or files it isn't meant to
 * have still finds only its own private store. The Assistant gateway stays
 * on the Mac, holding every credential; the container's only way out is a
 * relay to it.
 *
 * - `assistantContainerSpec` is the one place the container is described:
 *   its user, read-only root, capabilities, privileges, limits, tmpfs, its
 *   two mounts (its private store, and its Skills read-only) and its network. `dockerRunArgs` says the same to `docker run -i`.
 * - The container joins `sf-assistant`, made `--internal`, so it has no route
 *   out. Docker Desktop can't route from an internal network to the Mac, so a
 *   relay container (`sf-assistant-relay`, as `sf-assistant-gateway` on that
 *   network) sits on it and on its own network, passing TCP to the gateway on
 *   the Mac's loopback through host.docker.internal, as the sandboxes' relay
 *   does (ADR-0012). It holds nothing secret.
 * - `AssistantContainers` is the port ProcessAssistant starts it through:
 *   `DockerAssistantContainers` with the Docker CLI, a fake in tests.
 */

/** The Assistant's image, built by `make assistant-image`. */
export const ASSISTANT_IMAGE = "software-factory-assistant";
/** The Assistant's container: one at a time, kept warm. */
export const ASSISTANT_CONTAINER = "sf-assistant";
/** The Assistant's network: `--internal`, so it has no way out but the relay to the gateway. */
export const ASSISTANT_NETWORK = "sf-assistant";
/** The relay's own network, its way to the Mac: only the relay is on it. */
export const ASSISTANT_EGRESS_NETWORK = "sf-assistant-egress";
/** The relay container: on both networks, it passes TCP from the Assistant to its gateway on the Mac. */
export const ASSISTANT_RELAY = "sf-assistant-relay";
/** The Docker names one Assistant's container, networks and relay go by. */
export interface AssistantContainerNames {
  readonly container: string;
  readonly network: string;
  readonly egressNetwork: string;
  readonly relay: string;
}

/** The live Assistant's names. */
export const ASSISTANT_CONTAINER_NAMES: AssistantContainerNames = {
  container: ASSISTANT_CONTAINER,
  network: ASSISTANT_NETWORK,
  egressNetwork: ASSISTANT_EGRESS_NETWORK,
  relay: ASSISTANT_RELAY,
};

/**
 * Today's names with `suffix` (a dash, then lowercase letters, digits, `_`,
 * `.` or `-`) on the end of each, so a second runner, like the opt-in
 * contract test's, never removes or reuses the owner's running Assistant.
 */
export function assistantContainerNames(suffix = ""): AssistantContainerNames {
  if (suffix === "") return ASSISTANT_CONTAINER_NAMES;
  if (!/^-[a-z0-9][a-z0-9_.-]*$/.test(suffix)) {
    throw new Error(`A container name suffix is a dash, then lowercase letters, digits, "_", "." or "-" (${JSON.stringify(suffix)}).`);
  }
  return {
    container: `${ASSISTANT_CONTAINER}${suffix}`,
    network: `${ASSISTANT_NETWORK}${suffix}`,
    egressNetwork: `${ASSISTANT_EGRESS_NETWORK}${suffix}`,
    relay: `${ASSISTANT_RELAY}${suffix}`,
  };
}

/** Where the Assistant's code is in its image. */
export const ASSISTANT_IMAGE_ENTRY = "/app/packages/assistant/src/zone/main.ts";

/** The uid:gid the Assistant runs as in its container: the owner's, so its private store stays theirs. Never root. */
export interface ContainerUser {
  readonly uid: number;
  readonly gid: number;
}

/** A bind mount: the only kind the Assistant gets. Only its data folder is writable. */
export interface ContainerMount {
  readonly type: "bind";
  readonly source: string;
  readonly target: string;
  readonly readOnly: boolean;
}

/**
 * The Assistant's container, field by field, in the shape `docker inspect`
 * would show it: what tests assert, and all `docker run` is told.
 */
export interface AssistantContainerSpec {
  readonly name: string;
  readonly image: string;
  readonly cmd: readonly string[];
  readonly user: string;
  readonly workdir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly readOnlyRootfs: true;
  readonly capDrop: readonly string[];
  readonly capAdd: readonly string[];
  readonly securityOpt: readonly string[];
  readonly privileged: false;
  readonly init: true;
  readonly memory: string;
  readonly cpus: string;
  readonly pidsLimit: number;
  readonly tmpfs: Readonly<Record<string, string>>;
  readonly mounts: readonly ContainerMount[];
  readonly network: string;
  readonly publishedPorts: readonly string[];
}

export interface AssistantContainerOptions {
  /** The Assistant's private store (its memory and access log): mounted at the same path, its one writable mount. */
  readonly dataDir: string;
  /** Where the factory writes each Task's Skills: mounted read-only at the same path. Nothing else of the Mac's is mounted. */
  readonly skillsDir?: string;
  /** Its env: its own `ASSISTANT_*` settings, never a credential or the gateway's key. */
  readonly env: Readonly<Record<string, string>>;
  readonly user: ContainerUser;
  readonly image?: string;
  /** The container's and its network's names: its runner's `names`, else the live Assistant's. */
  readonly names?: AssistantContainerNames;
}

/**
 * The Assistant's container: the owner's uid:gid (never root), a read-only
 * root filesystem, no capabilities, no new privileges, memory, CPU and
 * process limits, a tmpfs `/tmp`, one writable mount (its private store, at
 * the same path), a read-only one for its Skills if given, and the internal
 * network alone, with no published port.
 */
export function assistantContainerSpec(options: AssistantContainerOptions): AssistantContainerSpec {
  const { dataDir, env, user } = options;
  const names = options.names ?? ASSISTANT_CONTAINER_NAMES;
  if (!Number.isInteger(user.uid) || !Number.isInteger(user.gid) || user.uid < 0 || user.gid < 0) throw new Error("The Assistant's container needs a uid and gid.");
  if (user.uid === 0) throw new Error("The Assistant's container never runs as root: start the factory as your own user.");
  if (!isAbsolute(dataDir) || /[,\n\r\0]/.test(dataDir)) {
    throw new Error(`The Assistant's data folder must be an absolute path without commas or line breaks to mount in its container (${JSON.stringify(dataDir)}).`);
  }
  const { skillsDir } = options;
  if (skillsDir !== undefined && (!isAbsolute(skillsDir) || /[,\n\r\0]/.test(skillsDir))) {
    throw new Error(`The Assistant's Skills folder must be an absolute path without commas or line breaks to mount in its container (${JSON.stringify(skillsDir)}).`);
  }
  return {
    name: names.container,
    image: options.image ?? ASSISTANT_IMAGE,
    cmd: ["node", ASSISTANT_IMAGE_ENTRY],
    user: `${user.uid}:${user.gid}`,
    workdir: `${dataDir}/workspace`,
    env: { ...env },
    readOnlyRootfs: true,
    capDrop: ["ALL"],
    capAdd: [],
    securityOpt: ["no-new-privileges"],
    privileged: false,
    init: true,
    memory: "1g",
    cpus: "1",
    pidsLimit: 256,
    tmpfs: { "/tmp": "rw,noexec,nosuid,nodev,size=64m" },
    mounts: [
      { type: "bind", source: dataDir, target: dataDir, readOnly: false },
      ...(skillsDir === undefined ? [] : [{ type: "bind" as const, source: skillsDir, target: skillsDir, readOnly: true }]),
    ],
    network: names.network,
    publishedPorts: [],
  };
}

/** `docker run -i` arguments for `spec`: everything it says, and nothing more. Env values here are never secret (the key comes on stdin). */
export function dockerRunArgs(spec: AssistantContainerSpec): string[] {
  return [
    "run",
    "-i",
    "--rm",
    "--name",
    spec.name,
    "--user",
    spec.user,
    "--read-only",
    ...spec.capDrop.flatMap((cap) => ["--cap-drop", cap]),
    ...spec.securityOpt.flatMap((option) => ["--security-opt", option]),
    ...(spec.init ? ["--init"] : []),
    "--memory",
    spec.memory,
    "--cpus",
    spec.cpus,
    "--pids-limit",
    String(spec.pidsLimit),
    ...Object.entries(spec.tmpfs).flatMap(([path, options]) => ["--tmpfs", `${path}:${options}`]),
    ...spec.mounts.flatMap((mount) => ["--mount", `type=${mount.type},source=${mount.source},target=${mount.target}${mount.readOnly ? ",readonly" : ""}`]),
    "--network",
    spec.network,
    "--workdir",
    spec.workdir,
    ...Object.entries(spec.env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    spec.image,
    ...spec.cmd,
  ];
}

/**
 * The relay: a TCP pass-through to the gateway, run with `node -e` in the
 * Assistant's image. Its one argument is the gateway's port on the Mac, which
 * Docker Desktop forwards as host.docker.internal to the Mac's loopback.
 * Twin: RELAY_SCRIPT in agent-runner-sandcastle's sandbox-network.ts.
 */
const RELAY_SCRIPT = [
  'const net = require("net");',
  "const port = Number(process.argv[1]);",
  "net.createServer((client) => {",
  '  const host = net.connect(port, "host.docker.internal");',
  "  const end = () => { client.destroy(); host.destroy(); };",
  '  client.on("error", end); host.on("error", end); client.on("close", end); host.on("close", end);',
  "  client.pipe(host).pipe(client);",
  `}).listen(${GATEWAY_CONTAINER_PORT});`,
].join("\n");

function relayRunArgs(gatewayPort: number, image: string, user: ContainerUser, names: AssistantContainerNames): string[] {
  return [
    "run",
    "--detach",
    "--name",
    names.relay,
    "--network",
    names.egressNetwork,
    "--add-host",
    "host.docker.internal:host-gateway",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--init",
    "--user",
    `${user.uid}:${user.gid}`,
    "--pids-limit",
    "64",
    "--memory",
    "128m",
    "--cpus",
    "0.5",
    "--entrypoint",
    "node",
    image,
    "-e",
    RELAY_SCRIPT,
    String(gatewayPort),
  ];
}

/** Why the Assistant's container can't start (Docker not running, the image missing, a network it can't trust), in words for the owner. */
export class ContainerUnavailable extends Error {}

/** What the owner can do instead of fixing Docker, said after every reason. */
const OR_PROCESS = "Or choose “A process on this Mac” under Run the Assistant in, on the Assistant's model card (Assistant settings).";

/** The owner's words when Docker isn't running. */
export const DOCKER_NOT_RUNNING = `Docker isn't running, so the Assistant can't start in its container. Start Docker Desktop. ${OR_PROCESS}`;

/** The owner's words when the Assistant's image hasn't been built. */
export function imageMissing(image: string): string {
  return `The Assistant's image ${image} is missing, so the Assistant can't start in its container. Build it with \`make assistant-image\`. ${OR_PROCESS}`;
}

/** The owner's words when the Assistant's image holds older zone code than the factory's, or doesn't say which (an image from before the label). It still starts. */
export const STALE_IMAGE = "The Assistant's image is older than the factory's code. Rebuild it with `make assistant-image`, then restart.";

/** What `prepare` found of the image: which zone code it holds, from its label (zone-code.ts), or undefined when it has no such label. */
export interface PreparedImage {
  readonly code: string | undefined;
}

/** The Assistant's container, started: its stdin and stdout carry JSON lines (channel.ts), its stderr is its log. */
export interface RunningContainer {
  readonly child: ChildProcess;
  /** Stops the container (and with it the Assistant's process). */
  stop(): void;
}

/** How the factory starts the Assistant's container: Docker in the factory, a fake in tests. */
export interface AssistantContainers {
  /**
   * Makes ready what the container needs: Docker running, the image there,
   * the internal network, and the relay to the gateway's port (when a gateway
   * runs). Rejects with `ContainerUnavailable` saying what's missing.
   * Resolves with which zone code the image holds.
   */
  prepare(options: { readonly gatewayPort?: number; readonly image: string }): Promise<PreparedImage>;
  /** Starts the container `spec` describes, with `docker run -i`. */
  run(spec: AssistantContainerSpec): RunningContainer;
  /** The uid:gid the container runs as. */
  readonly user: ContainerUser;
  /** The names its container and networks go by: build the spec with them. */
  readonly names: AssistantContainerNames;
}

/** A Docker CLI call: its stdout, or a rejection with Docker's error. */
export type DockerCli = (args: readonly string[]) => Promise<string>;

/** What the Docker CLI's own process gets of the factory's env: where Docker is, and nothing secret. */
function dockerCliEnv(env: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const result: Record<string, string | undefined> = {};
  for (const name of ["PATH", "HOME", "LANG", "TZ", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY"]) {
    if (env[name] !== undefined) result[name] = env[name]!;
  }
  return result as NodeJS.ProcessEnv;
}

const realDocker: DockerCli = async (args) => (await promisify(execFile)("docker", [...args], { env: dockerCliEnv(process.env), timeout: 60_000 })).stdout;

export interface DockerAssistantContainersOptions {
  readonly docker?: DockerCli;
  /** Starts `docker` with these arguments (tests stand in a fake). */
  readonly spawnDocker?: (args: readonly string[]) => ChildProcess;
  readonly user?: ContainerUser;
  /** Goes on the end of every container and network name (`assistantContainerNames`), so this runner never touches the live Assistant's. None: today's names. */
  readonly nameSuffix?: string;
}

/** The owner's uid:gid, as the factory runs. */
function factoryUser(): ContainerUser {
  return { uid: process.getuid?.() ?? -1, gid: process.getgid?.() ?? -1 };
}

/** The Assistant's container on Docker, through the Docker CLI. Verified on Docker Desktop for Mac only, like the sandboxes' relay (ADR-0012). */
export class DockerAssistantContainers implements AssistantContainers {
  readonly #docker: DockerCli;
  readonly #spawn: (args: readonly string[]) => ChildProcess;
  readonly user: ContainerUser;
  readonly names: AssistantContainerNames;

  constructor(options: DockerAssistantContainersOptions = {}) {
    this.names = assistantContainerNames(options.nameSuffix);
    this.#docker = options.docker ?? realDocker;
    this.#spawn = options.spawnDocker ?? ((args) => spawn("docker", [...args], { stdio: ["pipe", "pipe", "inherit"], env: dockerCliEnv(process.env) }));
    this.user = options.user ?? factoryUser();
  }

  async prepare(options: { readonly gatewayPort?: number; readonly image: string }): Promise<PreparedImage> {
    const docker = this.#docker;
    try {
      await docker(["version", "--format", "{{.Server.Version}}"]);
    } catch {
      throw new ContainerUnavailable(DOCKER_NOT_RUNNING);
    }
    let labels: string;
    try {
      labels = await docker(["image", "inspect", "--format", "{{json .Config.Labels}}", options.image]);
    } catch {
      throw new ContainerUnavailable(imageMissing(options.image));
    }
    const prepared = { code: zoneCodeLabel(labels) };
    try {
      // A container left from before (the factory stopped without stopping it) goes first: one Assistant at a time.
      const names = this.names;
      await docker(["rm", "-f", names.container]).catch(() => "");
      await this.#ensureNetwork(names.network, true);
      await this.#ensureNetwork(names.egressNetwork, false);
      // The relay is started afresh for each gateway, since the gateway's port changes.
      await docker(["rm", "-f", names.relay]).catch(() => "");
      if (options.gatewayPort === undefined) return prepared;
      await docker(relayRunArgs(options.gatewayPort, options.image, this.user, names));
      await docker(["network", "connect", "--alias", GATEWAY_CONTAINER_HOST, names.network, names.relay]);
      return prepared;
    } catch (error) {
      if (error instanceof ContainerUnavailable) throw error;
      throw new ContainerUnavailable(`Docker couldn't make the Assistant's network or its relay to the gateway (${dockerReason(error)}). ${OR_PROCESS}`);
    }
  }

  async #ensureNetwork(name: string, internal: boolean): Promise<void> {
    let state: string | undefined;
    try {
      state = (await this.#docker(["network", "inspect", "--format", "{{.Internal}}", name])).trim();
    } catch {
      state = undefined;
    }
    if (state === undefined) {
      await this.#docker(["network", "create", ...(internal ? ["--internal"] : []), name]);
      return;
    }
    if (internal && state !== "true") {
      throw new ContainerUnavailable(
        `The Docker network ${name} exists but isn't internal, so the Assistant could reach anywhere on it. Remove it (docker network rm ${name}) and the factory makes it again. ${OR_PROCESS}`,
      );
    }
  }

  run(spec: AssistantContainerSpec): RunningContainer {
    const child = this.#spawn(dockerRunArgs(spec));
    return {
      child,
      stop: () => {
        child.kill();
        // `docker run` passes the signal on; this makes sure the container goes even if the CLI was already gone.
        this.#docker(["rm", "-f", spec.name]).catch(() => "");
      },
    };
  }
}

/** The zone code label among an image's labels, as `docker image inspect` gives them in JSON (`null` with none). */
function zoneCodeLabel(labels: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(labels);
    const code = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)[ZONE_CODE_LABEL] : undefined;
    return typeof code === "string" && code !== "" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Docker's error, on one line and short: never a value of ours (nothing secret is on its command line). */
function dockerReason(error: unknown): string {
  const text = error instanceof Error ? ((error as { stderr?: unknown }).stderr ?? error.message) : String(error);
  return String(text).replace(/\s+/g, " ").trim().slice(0, 200) || "no reason given";
}

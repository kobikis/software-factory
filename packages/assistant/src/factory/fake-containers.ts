import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GATEWAY_CONTAINER_URL } from "../gateway-protocol.ts";
import {
  ASSISTANT_CONTAINER_NAMES,
  ASSISTANT_IMAGE_ENTRY,
  ContainerUnavailable,
  dockerRunArgs,
  type AssistantContainerNames,
  type AssistantContainers,
  type AssistantContainerSpec,
  type ContainerUser,
  type PreparedImage,
  type RunningContainer,
} from "./assistant-container.ts";
import { zoneCode } from "./zone-code.ts";

/** The Assistant's entry point on this machine, standing in for the image's. */
function localEntry(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "zone", "main.ts");
}

export interface FakeAssistantContainersOptions {
  /** What's missing, as the real one would say it (Docker not running, the image missing); asked at each start. */
  readonly problem?: () => string | undefined;
  /** The names it reports (`assistantContainerNames`): the live Assistant's unless given. */
  readonly names?: AssistantContainerNames;
  /** Which zone code its image's label says it holds (undefined: no label); this machine's own, as its code is, unless given. */
  readonly imageCode?: () => string | undefined;
  /** The code its image holds, standing in for the image's entry point (an older Assistant's, say): this machine's own unless given. */
  readonly entry?: string;
}

/**
 * A stand-in for Docker in tests (no `docker` runs): it records each spec and
 * its `docker run` arguments, and runs the Assistant's real code as a local
 * process speaking JSON lines on stdin and stdout, as it would in its
 * container, with only the spec's env and working folder. It plays the
 * relay's part too: the relay's address (sf-assistant-gateway:8080) leads to
 * the gateway's port, and any other gateway address leads nowhere, as it
 * would from the internal network.
 */
export class FakeAssistantContainers implements AssistantContainers {
  readonly user: ContainerUser = { uid: 501, gid: 20 };
  readonly specs: AssistantContainerSpec[] = [];
  readonly runArgs: string[][] = [];
  readonly prepared: { readonly gatewayPort?: number; readonly image: string }[] = [];
  /** Each container's first line on stdin, as the factory wrote it. */
  readonly firstLines: string[] = [];
  readonly #options: FakeAssistantContainersOptions;
  #gatewayPort: number | undefined;

  readonly names: AssistantContainerNames;

  constructor(options: FakeAssistantContainersOptions = {}) {
    this.#options = options;
    this.names = options.names ?? ASSISTANT_CONTAINER_NAMES;
  }

  async prepare(options: { readonly gatewayPort?: number; readonly image: string }): Promise<PreparedImage> {
    const problem = this.#options.problem?.();
    if (problem !== undefined) throw new ContainerUnavailable(problem);
    this.prepared.push(options);
    this.#gatewayPort = options.gatewayPort;
    return { code: this.#options.imageCode === undefined ? zoneCode() : this.#options.imageCode() };
  }

  run(spec: AssistantContainerSpec): RunningContainer {
    this.specs.push(spec);
    this.runArgs.push(dockerRunArgs(spec));
    const env: Record<string, string> = { ...spec.env };
    if (env.ASSISTANT_GATEWAY_URL !== undefined) {
      env.ASSISTANT_GATEWAY_URL =
        env.ASSISTANT_GATEWAY_URL === GATEWAY_CONTAINER_URL && this.#gatewayPort !== undefined ? `http://127.0.0.1:${this.#gatewayPort}` : "http://127.0.0.1:9";
    }
    const cmd = spec.cmd.map((part) => (part === ASSISTANT_IMAGE_ENTRY ? (this.#options.entry ?? localEntry()) : part === "node" ? process.execPath : part));
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd: spec.workdir, env: env as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "inherit"] });
    let first = "";
    const write = child.stdin!.write.bind(child.stdin!);
    // Notes the first line the factory writes (the gateway's key), to check where the key goes.
    child.stdin!.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (!first.includes("\n")) {
        first += String(chunk);
        if (first.includes("\n")) this.firstLines.push(first.slice(0, first.indexOf("\n")));
      }
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof child.stdin.write;
    return { child, stop: () => child.kill() };
  }
}

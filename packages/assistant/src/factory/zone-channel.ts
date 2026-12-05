import type { ChildProcess } from "node:child_process";
import type { FromAssistant } from "../protocol.ts";
import type { RunningContainer } from "./assistant-container.ts";

/**
 * The running Assistant as the factory talks to it, wherever it runs: the
 * same messages (protocol.ts) either way, and nothing new crosses.
 * - A process on the Mac: `fork`'s IPC channel.
 * - Its Docker container: JSON lines on the container's stdin and stdout
 *   (`docker run -i`), the first line on stdin being the gateway's key
 *   (zone/channel.ts), so the key is never in the container's env or spec.
 */
export interface AssistantZone {
  send(message: object): void;
  onMessage(listener: (message: FromAssistant) => void): void;
  onExit(listener: () => void): void;
  onError(listener: (error: Error) => void): void;
  kill(): void;
  /** Whether it has stopped. */
  readonly exited: boolean;
}

function stopped(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/** The Assistant as a process on the Mac, over `fork`'s IPC channel. */
export function forkedZone(child: ChildProcess): AssistantZone {
  return {
    send: (message) => void child.send(message),
    onMessage: (listener) => void child.on("message", listener),
    onExit: (listener) => void child.once("exit", listener),
    onError: (listener) => void child.on("error", listener),
    kill: () => void child.kill(),
    get exited() {
      return stopped(child);
    },
  };
}

/** The longest line the factory takes from the container: far more than any message (an access log of a month is the largest). */
const MAX_LINE_CHARS = 64 * 1024 * 1024;

/**
 * The Assistant in its container, over JSON lines. The factory writes the
 * gateway's key (or nothing) as the first line, then one message per line;
 * it takes from stdout only lines that are JSON objects with a `type`, and
 * drops anything else without echoing it.
 */
export function containerZone(container: RunningContainer, gatewayKey: string | undefined): AssistantZone {
  const { child } = container;
  const stdin = child.stdin!;
  stdin.on("error", () => {});
  const write = (line: string) => {
    if (!stdin.destroyed && stdin.writable) stdin.write(`${line}\n`);
  };
  write(JSON.stringify(gatewayKey === undefined ? {} : { gatewayKey }));
  const listeners: ((message: FromAssistant) => void)[] = [];
  let buffered = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    buffered += chunk;
    let end: number;
    while ((end = buffered.indexOf("\n")) !== -1) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      if (line !== "") take(line);
    }
    if (buffered.length > MAX_LINE_CHARS) {
      buffered = "";
      console.error("The Assistant's container wrote a line too long to be a message; it was dropped.");
    }
  });
  function take(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      message = undefined;
    }
    if (typeof message !== "object" || message === null || typeof (message as { type?: unknown }).type !== "string") {
      console.error("The Assistant's container wrote a line that isn't a message; it was dropped.");
      return;
    }
    for (const listener of listeners) listener(message as FromAssistant);
  }
  return {
    send: (message) => write(JSON.stringify(message)),
    onMessage: (listener) => void listeners.push(listener),
    onExit: (listener) => void child.once("exit", listener),
    onError: (listener) => void child.on("error", listener),
    kill: () => container.stop(),
    get exited() {
      return stopped(child);
    },
  };
}

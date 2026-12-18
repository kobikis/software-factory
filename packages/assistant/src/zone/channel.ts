import type { FromAssistant } from "../protocol.ts";

/**
 * How the Assistant's process talks to the factory: the same messages
 * (protocol.ts) either way.
 * - A process on the Mac: the IPC channel `fork` gives it.
 * - Its Docker container (ASSISTANT_CHANNEL=stdio, `docker run -i`): JSON
 *   lines, one message each, on stdin and stdout. The first line on stdin is
 *   what only the factory may hand it at start, `{"gatewayKey": …}`, so the
 *   gateway's key is never in the container's env, its command line or what
 *   `docker inspect` shows. Its logs go to stderr, so stdout carries messages only.
 */
export interface FactoryChannel {
  /** The gateway's key, when the factory handed it over the channel rather than in the env. */
  readonly gatewayKey?: string;
  send(message: FromAssistant): void;
  onMessage(listener: (message: unknown) => void): void;
  /** The factory went away. */
  onClose(listener: () => void): void;
}

export async function openChannel(env: Readonly<Record<string, string | undefined>>): Promise<FactoryChannel | undefined> {
  if (env.ASSISTANT_CHANNEL === "stdio") return stdioChannel();
  if (!process.send) return undefined;
  return {
    send: (message) => process.send!(message),
    onMessage: (listener) => process.on("message", listener),
    onClose: (listener) => process.on("disconnect", listener),
  };
}

function stdioChannel(): Promise<FactoryChannel> {
  // stdout carries messages and nothing else.
  console.log = console.error.bind(console);
  console.info = console.error.bind(console);
  console.debug = console.error.bind(console);
  const listeners: ((message: unknown) => void)[] = [];
  const closers: (() => void)[] = [];
  const waiting: unknown[] = [];
  // A line's chunks until its newline comes: a ~33 MB StartTask arrives in many, and only each new one is searched.
  const partial: string[] = [];
  let first: ((line: string) => void) | undefined;
  const firstLine = new Promise<string>((resolve) => (first = resolve));
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    if (!chunk.includes("\n")) {
      partial.push(chunk);
      return;
    }
    let buffered = partial.join("") + chunk;
    partial.length = 0;
    let end: number;
    while ((end = buffered.indexOf("\n")) !== -1) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      if (line === "") continue;
      if (first !== undefined) {
        const take = first;
        first = undefined;
        take(line);
        continue;
      }
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        console.error("The Assistant ignored a line from the factory that wasn't JSON.");
        continue;
      }
      // Kept until the Assistant listens, so nothing sent early is lost.
      if (listeners.length === 0) waiting.push(message);
      else for (const listener of listeners) listener(message);
    }
    if (buffered !== "") partial.push(buffered);
  });
  process.stdin.on("end", () => {
    first?.("{}");
    for (const close of closers) close();
  });
  return firstLine.then((line) => {
    let gatewayKey: unknown;
    try {
      gatewayKey = (JSON.parse(line) as { gatewayKey?: unknown } | null)?.gatewayKey;
    } catch {
      gatewayKey = undefined;
    }
    return {
      ...(typeof gatewayKey === "string" && gatewayKey !== "" && { gatewayKey }),
      send: (message) => void process.stdout.write(`${JSON.stringify(message)}\n`),
      onMessage: (listener) => {
        listeners.push(listener);
        for (const message of waiting.splice(0)) listener(message);
      },
      onClose: (listener) => void closers.push(listener),
    };
  });
}

import { createInterface } from "node:readline";

/** Where the owner is asked before anything is spent. */
export interface Terminal {
  /** Whether someone is there to read the plan and answer: false in a pipe, a schedule or an agent's shell. */
  readonly isTTY: boolean;
  /** What they typed; empty when they closed the terminal's input or pressed Ctrl-C. */
  ask(question: string): Promise<string>;
}

type Stream<T> = T & { readonly isTTY?: boolean };

/** The terminal the command was started in. */
export function ownersTerminal(input: Stream<NodeJS.ReadableStream> = process.stdin, output: Stream<NodeJS.WritableStream> = process.stdout): Terminal {
  return {
    isTTY: input.isTTY === true && output.isTTY === true,
    ask: (question) =>
      new Promise((resolve) => {
        const lines = createInterface({ input, output });
        lines.once("close", () => resolve(""));
        lines.once("SIGINT", () => lines.close());
        lines.question(question, (answer) => {
          resolve(answer);
          lines.close();
        });
      }),
  };
}

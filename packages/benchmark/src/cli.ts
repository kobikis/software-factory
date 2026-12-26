// The Benchmark's command line (`npm run benchmark -- check`, `run`). Runs on plain Node (type stripping), no build step.
// Reads the owner's env file (SF_ENV_FILE, default ~/.config/software-factory/env) as the service does. See command.ts.
import { KeychainConnectionSecrets } from "@software-factory/secret-store-keychain";
import { envWithFile } from "@software-factory/service/env-file";
import { benchmarkCommand } from "./command.ts";
import { CLAUDE_CREDENTIALS, openBenchmark, openRunnableBenchmark } from "./open-benchmark.ts";
import { openPretendBenchmark } from "./pretend.ts";
import { ownersTerminal } from "./terminal.ts";

// Ctrl-C always ends the command, between two sandboxes too: the runner's own handler removes its sandboxes but leaves
// the process alone. It gets to do that first.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => setImmediate(() => process.exit(130)));

/** The live factory runs as a service, which sees the env file and never this shell: nor may a key that only the shell has be spent on. */
const factoryEnv = () => envWithFile(process.env, CLAUDE_CREDENTIALS);

/** Where the Claude for the factory card keeps its key, as the live factory picks it. */
function connectionSecrets(env: ReturnType<typeof factoryEnv>) {
  const inMemory = process.platform !== "darwin" || env.FACTORY_CONNECTION_SECRETS?.trim() === "memory";
  return inMemory ? { read: async () => undefined } : new KeychainConnectionSecrets();
}

try {
  process.exitCode = await benchmarkCommand(process.argv.slice(2), {
    print: (text) => console.log(text),
    terminal: ownersTerminal(),
    open: async () => openBenchmark({ env: factoryEnv() }),
    async openToRun({ pretend }) {
      if (pretend) return openPretendBenchmark();
      const env = factoryEnv();
      return openRunnableBenchmark({ env, connectionSecrets: connectionSecrets(env) });
    },
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

// The Benchmark's command line (`npm run benchmark -- check`). Runs on plain Node (type stripping), no build step.
// Reads the owner's env file (SF_ENV_FILE, default ~/.config/software-factory/env) as the service does. See command.ts.
import { envWithFile } from "@software-factory/service/env-file";
import { benchmarkCommand } from "./command.ts";
import { openBenchmark } from "./open-benchmark.ts";

try {
  process.exitCode = await benchmarkCommand(process.argv.slice(2), {
    print: (text) => console.log(text),
    open: () => openBenchmark({ env: envWithFile(process.env) }),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

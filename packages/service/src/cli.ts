// Command line for the service scripts in ../bin. Runs on plain Node (type stripping), no build step.
//
//   node cli.ts bind-address
//     Prints the address the UI should listen on, from FACTORY_BIND; exits 1 with the reason if refused.
//   node cli.ts launch-agent --label L --launcher F --working-directory D --path P --log-file F
//     Prints the LaunchAgent plist.
//   node cli.ts restart-drain [--cancel]   (npm run restart:drain)
//     Asks the running factory to restart when idle (or cancels that), over its local API, with the
//     owner's env file (SF_ENV_FILE, default ~/.config/software-factory/env) read as run.sh reads it.
import { networkInterfaces } from "node:os";
import { parseArgs } from "node:util";
import { selectBindAddress } from "./bind-address.ts";
import { envWithFile } from "./env-file.ts";
import { renderLaunchAgent } from "./launch-agent.ts";
import { requestDrain } from "./restart-drain.ts";

const [command, ...rest] = process.argv.slice(2);

switch (command) {
  case "bind-address": {
    const result = selectBindAddress(process.env.FACTORY_BIND, networkInterfaces());
    if (!result.ok) {
      console.error(result.reason);
      process.exit(1);
    }
    console.log(result.host);
    break;
  }
  case "launch-agent": {
    const { values } = parseArgs({
      args: rest,
      options: {
        label: { type: "string" },
        launcher: { type: "string" },
        "working-directory": { type: "string" },
        path: { type: "string" },
        "log-file": { type: "string" },
      },
      strict: true,
    });
    const { label, launcher, "working-directory": workingDirectory, path, "log-file": logFile } = values;
    if (!label || !launcher || !workingDirectory || !path || !logFile) {
      console.error("launch-agent needs --label, --launcher, --working-directory, --path and --log-file");
      process.exit(2);
    }
    process.stdout.write(renderLaunchAgent({ label, launcher, workingDirectory, path, logFile }));
    break;
  }
  case "restart-drain": {
    const { values } = parseArgs({ args: rest, options: { cancel: { type: "boolean" } }, strict: true });
    let env;
    try {
      env = envWithFile(process.env);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
    const result = await requestDrain(env, { cancel: values.cancel === true });
    if (!result.ok) {
      console.error(result.error);
      process.exit(1);
    }
    console.log(result.message);
    break;
  }
  default:
    console.error("usage: cli.ts bind-address | launch-agent --label L --launcher F --working-directory D --path P --log-file F | restart-drain [--cancel]");
    process.exit(2);
}

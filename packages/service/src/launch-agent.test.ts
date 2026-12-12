import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { renderLaunchAgent } from "./launch-agent.ts";

/** Parses a plist the way macOS does, so the test checks what launchd will read, not our string building. */
function parsePlist(xml: string): Record<string, unknown> {
  execFileSync("plutil", ["-lint", "-s", "-"], { input: xml });
  return JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml }).toString());
}

const options = {
  label: "local.software-factory",
  launcher: "/Users/owner/code/software-factory/packages/service/bin/run.sh",
  workingDirectory: "/Users/owner/code/software-factory",
  path: "/opt/homebrew/bin:/usr/bin:/bin",
  logFile: "/Users/owner/Library/Logs/software-factory/service.log",
};

describe.skipIf(process.platform !== "darwin")("renderLaunchAgent", () => {
  it("starts the factory service at login and restarts it whenever it exits", () => {
    const plist = parsePlist(renderLaunchAgent(options));
    expect(plist).toMatchObject({
      Label: "local.software-factory",
      ProgramArguments: ["/Users/owner/code/software-factory/packages/service/bin/run.sh"],
      WorkingDirectory: "/Users/owner/code/software-factory",
      RunAtLoad: true,
      KeepAlive: true,
    });
    expect(plist.ThrottleInterval).toBeGreaterThanOrEqual(10);
  });

  it("restarts it on any exit code, so a drain's exit (75, apps/web RESTART_EXIT_CODE) brings it back", () => {
    const plist = parsePlist(renderLaunchAgent(options));
    // `KeepAlive: true` restarts on every exit; a dict with `SuccessfulExit` would restart only on some.
    expect(plist.KeepAlive).toBe(true);
  });

  it("runs the production server with the owner's tool PATH and logs to one file", () => {
    const plist = parsePlist(renderLaunchAgent(options));
    expect(plist).toMatchObject({
      EnvironmentVariables: { PATH: "/opt/homebrew/bin:/usr/bin:/bin", NODE_ENV: "production" },
      StandardOutPath: "/Users/owner/Library/Logs/software-factory/service.log",
      StandardErrorPath: "/Users/owner/Library/Logs/software-factory/service.log",
    });
  });

  it("keeps secrets out of the plist: only PATH, NODE_ENV and the service's label are set there", () => {
    const plist = parsePlist(renderLaunchAgent(options));
    expect(Object.keys(plist.EnvironmentVariables as object).sort()).toEqual(["FACTORY_SERVICE_LABEL", "NODE_ENV", "PATH"]);
  });

  it("tells the server it runs as the service, so Factory settings → Agents can offer Restart now", () => {
    const plist = parsePlist(renderLaunchAgent(options));
    expect(plist.EnvironmentVariables).toMatchObject({ FACTORY_SERVICE_LABEL: "local.software-factory" });
  });

  it("escapes paths that contain XML special characters", () => {
    const plist = parsePlist(
      renderLaunchAgent({ ...options, workingDirectory: "/Users/owner/R&D <factory>", launcher: "/Users/owner/R&D <factory>/run.sh" }),
    );
    expect(plist.WorkingDirectory).toBe("/Users/owner/R&D <factory>");
    expect(plist.ProgramArguments).toEqual(["/Users/owner/R&D <factory>/run.sh"]);
  });
});

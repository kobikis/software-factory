import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// These tests run the owner-facing scripts for real, but against a throwaway HOME and a fake
// `launchctl`, so they never touch this machine's LaunchAgents.
const repo = resolve(import.meta.dirname, "../../..");
const bin = join(repo, "packages/service/bin");
const label = "local.software-factory";

let home: string;
let fakes: string;
let launchctlLog: string;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "sf-service-"));
  home = join(root, "home");
  fakes = join(root, "fakes");
  launchctlLog = join(root, "launchctl.log");
  mkdirSync(home);
  mkdirSync(fakes);
  // Records every call. `print` reports the job as not loaded unless it was bootstrapped.
  writeExecutable(
    join(fakes, "launchctl"),
    `#!/bin/sh
echo "$*" >> "${launchctlLog}"
if [ "$1" = print ]; then grep -q '^bootstrap' "${launchctlLog}" && ! grep -q '^bootout' "${launchctlLog}"; exit $?; fi
exit 0
`,
  );
  // Stands in for \`next\`: shows its arguments and whether the Slack tokens reached it.
  writeExecutable(
    join(fakes, "next"),
    `#!/bin/sh
echo "next $*"
echo "SLACK_BOT_TOKEN=\${SLACK_BOT_TOKEN:-unset} SLACK_APP_TOKEN=\${SLACK_APP_TOKEN:-unset} cwd=$(pwd)"
echo "FACTORY_LISTEN_HOST=\${FACTORY_LISTEN_HOST:-unset}"
`,
  );
});

afterEach(() => {
  rmSync(resolve(home, ".."), { recursive: true, force: true });
});

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function run(script: string, args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync(join(bin, script), args, {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      // The fake comes first on PATH too, so even a bare `launchctl` can't reach the real one.
      PATH: `${fakes}:${process.env.PATH}`,
      SF_LAUNCHCTL: join(fakes, "launchctl"),
      SF_NEXT_BIN: join(fakes, "next"),
      ...env,
    },
  });
}

function launchctlCalls(): string[] {
  return existsSync(launchctlLog) ? readFileSync(launchctlLog, "utf8").trim().split("\n") : [];
}

const plistPath = () => join(home, "Library/LaunchAgents", `${label}.plist`);
const envFile = () => join(home, ".config/software-factory/env");
const uid = () => execFileSync("id", ["-u"]).toString().trim();

function parsePlist(path: string): Record<string, unknown> {
  return JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", path]).toString());
}

// Each test spawns the real shell scripts, and they start node: under a full parallel run that
// takes far longer than Vitest's 5-second default, which made these tests time out now and then.
const SCRIPT_TIMEOUT = { timeout: 30_000 };

describe("run.sh, the launcher launchd starts", SCRIPT_TIMEOUT, () => {
  it("starts the production UI server on loopback with the Slack tokens from the owner's env file", () => {
    mkdirSync(join(home, ".config/software-factory"), { recursive: true });
    writeFileSync(envFile(), "SLACK_BOT_TOKEN=xoxb-test\nSLACK_APP_TOKEN=xapp-test\nFACTORY_PORT=3200\n");

    const result = run("run.sh");

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("next start -H 127.0.0.1 -p 3200");
    expect(result.stdout).toContain("SLACK_BOT_TOKEN=xoxb-test SLACK_APP_TOKEN=xapp-test");
    expect(result.stdout).toContain(`cwd=${join(repo, "apps/web")}`);
    // The server learns where it listens, so it can refuse to serve beyond loopback without the owner token.
    expect(result.stdout).toContain("FACTORY_LISTEN_HOST=127.0.0.1");
  });

  it("defaults to port 3000 on loopback without an env file", () => {
    const result = run("run.sh");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("next start -H 127.0.0.1 -p 3000");
  });

  it("refuses to start when asked to listen beyond loopback and Tailscale", () => {
    mkdirSync(join(home, ".config/software-factory"), { recursive: true });
    writeFileSync(envFile(), "FACTORY_BIND=0.0.0.0\n");

    const result = run("run.sh");

    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("next start");
    expect(result.stderr).toContain("FACTORY_BIND=0.0.0.0 is not allowed");
  });
});

describe.skipIf(process.platform !== "darwin")("install.sh and uninstall.sh", SCRIPT_TIMEOUT, () => {
  it("installs a LaunchAgent for this checkout and loads it into the owner's login session", () => {
    const result = run("install.sh", ["--no-build"]);

    expect(result.status, result.stderr).toBe(0);
    expect(parsePlist(plistPath())).toMatchObject({
      Label: label,
      ProgramArguments: [join(bin, "run.sh")],
      WorkingDirectory: repo,
      RunAtLoad: true,
      KeepAlive: true,
      StandardOutPath: join(home, "Library/Logs/software-factory/service.log"),
    });
    expect(existsSync(join(home, "Library/Logs/software-factory"))).toBe(true);
    expect(launchctlCalls()).toContain(`bootstrap gui/${uid()} ${plistPath()}`);
  });

  it("puts the node it was installed with on the service's PATH", () => {
    run("install.sh", ["--no-build"]);
    const env = parsePlist(plistPath()).EnvironmentVariables as { PATH: string };
    const nodeDir = resolve(execFileSync("sh", ["-c", "command -v node"]).toString().trim(), "..");
    expect(env.PATH.split(":")).toContain(nodeDir);
  });

  it("creates a private env file with a fresh owner token once, and keeps the owner's edits on reinstall", () => {
    run("install.sh", ["--no-build"]);
    expect(statSync(envFile()).mode & 0o777).toBe(0o600);
    const created = readFileSync(envFile(), "utf8");
    expect(created).toContain("SLACK_BOT_TOKEN");
    const token = /^FACTORY_OWNER_TOKEN=([0-9a-f]{64})$/m.exec(created)?.[1];
    expect(token).toBeDefined();

    writeFileSync(envFile(), `SLACK_BOT_TOKEN=xoxb-mine\nFACTORY_OWNER_TOKEN=${token}\n`);
    const again = run("install.sh", ["--no-build"]);

    expect(again.status, again.stderr).toBe(0);
    expect(readFileSync(envFile(), "utf8")).toBe(`SLACK_BOT_TOKEN=xoxb-mine\nFACTORY_OWNER_TOKEN=${token}\n`);
    // The loaded job is unloaded before the new definition is loaded.
    const calls = launchctlCalls();
    expect(calls.lastIndexOf(`bootout gui/${uid()}/${label}`)).toBeGreaterThan(calls.indexOf(`bootstrap gui/${uid()} ${plistPath()}`));
    expect(calls.at(-1)).toBe(`bootstrap gui/${uid()} ${plistPath()}`);
  });

  it("adds an owner token to an env file that has none, keeping everything else", () => {
    mkdirSync(join(home, ".config/software-factory"), { recursive: true });
    writeFileSync(envFile(), "SLACK_BOT_TOKEN=xoxb-mine\n");

    const result = run("install.sh", ["--no-build"]);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(envFile(), "utf8")).toMatch(/^SLACK_BOT_TOKEN=xoxb-mine\n(#.*\n)*FACTORY_OWNER_TOKEN=[0-9a-f]{64}\n$/);
    expect(result.stdout).toContain("FACTORY_OWNER_TOKEN");
  });

  it("dry run shows the plan and the plist but changes nothing", () => {
    const result = run("install.sh", ["--dry-run"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("<key>RunAtLoad</key>");
    expect(result.stdout).toContain(plistPath());
    expect(readdirSync(home)).toEqual([]);
    expect(launchctlCalls()).toEqual([]);
  });

  it("uninstall unloads and removes the LaunchAgent but keeps the env file and logs", () => {
    run("install.sh", ["--no-build"]);

    const result = run("uninstall.sh");

    expect(result.status, result.stderr).toBe(0);
    expect(launchctlCalls()).toContain(`bootout gui/${uid()}/${label}`);
    expect(existsSync(plistPath())).toBe(false);
    expect(existsSync(envFile())).toBe(true);
    expect(existsSync(join(home, "Library/Logs/software-factory"))).toBe(true);
  });

  it("uninstall does nothing when the service is not installed", () => {
    const result = run("uninstall.sh");
    expect(result.status, result.stderr).toBe(0);
    expect(launchctlCalls().filter((call) => call.startsWith("bootout"))).toEqual([]);
  });
});

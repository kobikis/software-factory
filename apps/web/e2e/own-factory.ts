import { expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// A factory of a test's own: a second `next start` of the build the main
// e2e server made, with its own data folder and env, for tests that need a
// different setup from the main server's (which runs on FACTORY_FAKE_SLACK=1).

const WEB_DIR = resolve(import.meta.dirname, "..");
const NEXT_BIN = resolve(WEB_DIR, "../../node_modules/next/dist/bin/next");

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? done(address.port) : fail(new Error("no port"))));
    });
  });
}

export interface OwnFactory {
  readonly url: string;
  /** Its data folder: the checkpoint and event log are in it. */
  readonly dataDir: string;
  /** The file its server's output goes to: every log line. */
  readonly logFile: string;
  /** The Assistant's private folder (ASSISTANT_DATA_DIR), unless `env` set another: its memory, workspace and Claude config. */
  readonly assistantDataDir: string;
  stop(): void;
}

/**
 * Starts a factory on fakes, in a temp data folder, with connection secrets
 * in memory (never the Keychain), plus `env` (or `env(url)`, for values that name the factory's own address). It shares the main server's
 * owner token, so the saved login works on it too.
 */
export async function startOwnFactory(env: Readonly<Record<string, string>> | ((url: string) => Readonly<Record<string, string>>)): Promise<OwnFactory> {
  const port = await freePort();
  const home = mkdtempSync(join(tmpdir(), "sf-e2e-own-"));
  const dataDir = join(home, "state");
  const logFile = join(home, "server.log");
  const log = openSync(logFile, "a");
  const url = `http://127.0.0.1:${port}`;
  const assistantDataDir = join(dataDir, "..", "assistant");
  const child: ChildProcess = spawn(process.execPath, [NEXT_BIN, "start", "-H", "127.0.0.1", "--port", String(port)], {
    cwd: WEB_DIR,
    detached: true,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      FACTORY_DATA_DIR: dataDir,
      FACTORY_BRAIN_PATH: "",
      FACTORY_CODING_HOURS: "off",
      FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0",
      ASSISTANT_DATA_DIR: assistantDataDir,
      ASSISTANT_RUNTIME: "canned",
      ASSISTANT_CONNECTORS: "demo",
      FACTORY_CONNECTION_SECRETS: "memory",
      FACTORY_FAKE_SLACK: "",
      SLACK_BOT_TOKEN: "",
      SLACK_APP_TOKEN: "",
      SLACK_FACTORY_CHANNEL: "",
      SLACK_OWNER_USER_ID: "",
      // Never real Telegram, whatever the test's own env says.
      TELEGRAM_BOT_TOKEN: "",
      // Factory settings → Agents asks a fake Docker unless the test says otherwise: never the docker CLI.
      FACTORY_FAKE_DOCKER: "unreachable",
      FACTORY_OWNER_TOKEN: process.env.SF_E2E_OWNER_TOKEN,
      ...(typeof env === "function" ? env(url) : env),
      FACTORY_FAKE_TELEGRAM: "1",
    },
  });
  closeSync(log);
  const stop = () => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  try {
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(url)).ok;
          } catch {
            return false;
          }
        },
        { timeout: 60_000 },
      )
      .toBe(true);
  } catch (error) {
    stop();
    throw error;
  }
  return { url, stop, assistantDataDir, dataDir, logFile };
}

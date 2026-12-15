import { defineConfig, devices } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Parallel worktrees each run their own e2e server: set SF_E2E_PORT to avoid clashes.
const PORT = Number(process.env.SF_E2E_PORT ?? 3100);

// The server keeps its Brain in a fresh git repo in a temp folder, never the
// owner's FACTORY_BRAIN_PATH. Set once in the main process; the test workers
// inherit it, so tests can inspect the repo.
process.env.SF_E2E_BRAIN_PATH ??= join(mkdtempSync(join(tmpdir(), "sf-e2e-")), "brain");
// The owner's login (README "Owner login"): the auth setup project logs in
// once and saves the cookie, which every other test starts with. The MCP
// server's bearer token is fixed too, so tests can call it as an agent would.
process.env.SF_E2E_OWNER_TOKEN ??= randomBytes(32).toString("hex");
process.env.SF_E2E_MCP_TOKEN ??= randomBytes(32).toString("hex");
process.env.SF_E2E_STORAGE_STATE ??= join(mkdtempSync(join(tmpdir(), "sf-e2e-auth-")), "owner.json");
// FACTORY_LOCAL_REPOS_ROOT: a temp folder with one git repo whose origin is on
// GitHub (never fetched), so an Order can be started from a folder path, and
// one Local repo (`offline`, no origin) with a commit on main.
if (!process.env.SF_E2E_LOCAL_REPOS_ROOT) {
  const root = join(mkdtempSync(join(tmpdir(), "sf-e2e-local-repos-")), "code");
  const repo = join(root, "turncall");
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "--quiet", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:kobikis/turncall-e2e.git"]);
  const offline = join(root, "offline");
  mkdirSync(offline, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", offline]);
  execFileSync("git", ["-C", offline, "-c", "user.name=Owner", "-c", "user.email=owner@example.com", "commit", "--quiet", "--allow-empty", "-m", "Start"]);
  // Brand-new Local repos, never onboarded (FACTORY_FAKE_NEW_REPOS): one for the UI's test, one for Slack's.
  for (const name of ["fresh", "fresh-slack"]) {
    const fresh = join(root, name);
    mkdirSync(fresh, { recursive: true });
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", fresh]);
    execFileSync("git", ["-C", fresh, "-c", "user.name=Owner", "-c", "user.email=owner@example.com", "commit", "--quiet", "--allow-empty", "-m", "Start"]);
  }
  process.env.SF_E2E_LOCAL_REPOS_ROOT = root;
}
// Likewise the Assistant's private data, never the owner's.
const ASSISTANT_DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-e2e-assistant-")), "assistant");
// And the factory's checkpoint: each e2e run starts from nothing.
// Set in the main process, so tests can read the factory's files (a Local repo's Tickets).
process.env.SF_E2E_DATA_DIR ??= join(mkdtempSync(join(tmpdir(), "sf-e2e-state-")), "state");

export default defineConfig({
  testDir: "apps/web/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // CI's runners have 2 cores, where Playwright would default to 1 worker; the tests mostly wait on the
  // server, so 2 keep both cores busy. A test that fails once on CI is tried again and reported flaky.
  workers: process.env.CI ? 2 : undefined,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "owner-login", testMatch: /owner-login\.setup\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], storageState: process.env.SF_E2E_STORAGE_STATE },
      dependencies: ["owner-login"],
      testIgnore: /assistant-restarts\.spec\.ts/,
    },
    // Tests that restart the Assistant's process run alone, after every other
    // test: a restart fails the Tasks and heartbeats in flight, which would
    // fail other tests' Assistant Tasks. CI runs them on a server of their own
    // (SF_E2E_RESTARTS_ALONE=1, with --project=assistant-restarts), so there
    // they wait only for the login.
    {
      name: "assistant-restarts",
      testMatch: /assistant-restarts\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], storageState: process.env.SF_E2E_STORAGE_STATE },
      dependencies: process.env.SF_E2E_RESTARTS_ALONE === "1" ? ["owner-login"] : ["chromium"],
      // One at a time: each restart would fail the Tasks of the other's Assistant.
      fullyParallel: false,
      workers: 1,
    },
  ],
  // The UI runs a real Foreman wired to in-memory fakes, with the Slack Surface
  // on a fake Slack, the Brain in a real git repo in a temp folder, and the
  // canned Assistant in its own process.
  webServer: {
    env: {
      FACTORY_FAKE_SLACK: "1",
      // The Slack user every test's Slack payloads come from: only the owner may ask the Assistant or change the factory.
      SLACK_OWNER_USER_ID: "UOWNER",
      // Telegram's Bot API is a fake in the server's process: nothing a test does can reach Telegram.
      FACTORY_FAKE_TELEGRAM: "1",
      TELEGRAM_BOT_TOKEN: "",
      // Connection secrets in memory, never the owner's Keychain.
      FACTORY_CONNECTION_SECRETS: "memory",
      FACTORY_OWNER_TOKEN: process.env.SF_E2E_OWNER_TOKEN,
      FACTORY_MCP_TOKEN: process.env.SF_E2E_MCP_TOKEN,
      FACTORY_BRAIN_PATH: process.env.SF_E2E_BRAIN_PATH,
      FACTORY_LOCAL_REPOS_ROOT: process.env.SF_E2E_LOCAL_REPOS_ROOT,
      FACTORY_FAKE_NEW_REPOS: "kobikis/onboarding-e2e,local/fresh,local/fresh-slack",
      FACTORY_FAKE_MISSING_REPOS: "kobikis/missing-e2e-*",
      // End-to-end tests need Runs to start whatever the time of day.
      FACTORY_CODING_HOURS: "off",
      // The Assistant runs in its own process, canned (the default): no model calls. The runtime isn't
      // set here, so the Connections page can switch it; a token's Check asks a fake Claude.
      ASSISTANT_DATA_DIR,
      FACTORY_DATA_DIR: process.env.SF_E2E_DATA_DIR,
      FACTORY_FAKE_CLAUDE_CHECK: "1",
      // Settings → Skills fetches from a made-up GitHub (apps/web/src/server/skill-source.ts): no test contacts GitHub.
      FACTORY_FAKE_SKILL_SOURCE: "1",
      // Settings → Agents asks a fake Docker, which isn't running: no test runs the docker CLI.
      FACTORY_FAKE_DOCKER: "unreachable",
      // GitHub's made-up repo and notifications for the Assistant, and a heartbeat every 3 seconds. Mail and the
      // calendar come only through MCP connections (spec #225): tests that need them run a factory of their own
      // on the fake MCP server (e2e/fake-gmail.ts).
      ASSISTANT_CONNECTORS: "demo",
      FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0.05",
      // Many tests start Orders on the same repo at once; the open-Order limit has its own Foreman tests.
      FACTORY_MAX_OPEN_ORDERS_PER_REPO: "1000",
      // Likewise the Run limit: parallel tests share this Foreman, and with the default 3 one test's Tickets
      // waited for another's to finish. The limit has its own Foreman tests.
      FACTORY_MAX_CONCURRENT_RUNS: "1000",
    },
    command: `npm run build --workspace @software-factory/web && npm run start --workspace @software-factory/web -- --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});

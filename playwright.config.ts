import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Parallel worktrees each run their own e2e server: set SF_E2E_PORT to avoid clashes.
const PORT = Number(process.env.SF_E2E_PORT ?? 3100);

// The server keeps its Brain in a fresh git repo in a temp folder, never the
// owner's FACTORY_BRAIN_PATH. Set once in the main process; the test workers
// inherit it, so tests can inspect the repo.
process.env.SF_E2E_BRAIN_PATH ??= join(mkdtempSync(join(tmpdir(), "sf-e2e-")), "brain");
// Likewise the Assistant's private data, never the owner's.
const ASSISTANT_DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-e2e-assistant-")), "assistant");
// And the factory's checkpoint: each e2e run starts from nothing.
const FACTORY_DATA_DIR = join(mkdtempSync(join(tmpdir(), "sf-e2e-state-")), "state");

export default defineConfig({
  testDir: "apps/web/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // The UI runs a real Foreman wired to in-memory fakes, with the Slack Surface
  // on a fake Slack, the Brain in a real git repo in a temp folder, and the
  // canned Assistant in its own process.
  webServer: {
    env: {
      FACTORY_FAKE_SLACK: "1",
      FACTORY_BRAIN_PATH: process.env.SF_E2E_BRAIN_PATH,
      FACTORY_FAKE_NEW_REPOS: "kobikis/onboarding-e2e",
      // End-to-end tests need Runs to start whatever the time of day.
      FACTORY_CODING_HOURS: "off",
      // The Assistant runs in its own process, canned: no model calls.
      ASSISTANT_DATA_DIR,
      FACTORY_DATA_DIR,
      ASSISTANT_RUNTIME: "canned",
      // Made-up mail with one urgent message, and a heartbeat every 3 seconds, so urgent news shows up during the run.
      ASSISTANT_CONNECTORS: "demo",
      FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0.05",
      // Many tests start Orders on the same repo at once; the open-Order limit has its own Foreman tests.
      FACTORY_MAX_OPEN_ORDERS_PER_REPO: "1000",
    },
    command: `npm run build --workspace @software-factory/web && npm run start --workspace @software-factory/web -- --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});

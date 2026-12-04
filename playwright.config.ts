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
  // on a fake Slack and the Brain in a real git repo in a temp folder.
  webServer: {
    env: {
      FACTORY_FAKE_SLACK: "1",
      FACTORY_BRAIN_PATH: process.env.SF_E2E_BRAIN_PATH,
      FACTORY_FAKE_NEW_REPOS: "kobikis/onboarding-e2e",
      // Many tests start Orders on the same repo at once; the open-Order limit has its own Foreman tests.
      FACTORY_MAX_OPEN_ORDERS_PER_REPO: "1000",
    },
    command: `npm run build --workspace @software-factory/web && npm run start --workspace @software-factory/web -- --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});

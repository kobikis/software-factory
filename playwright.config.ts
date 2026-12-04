import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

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
  // The UI runs a real Foreman wired to in-memory fakes, with the Slack Surface on a fake Slack.
  webServer: {
    env: { FACTORY_FAKE_SLACK: "1" },
    command: `npm run build --workspace @software-factory/web && npm run start --workspace @software-factory/web -- --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});

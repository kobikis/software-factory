import { expect, test } from "@playwright/test";

// The Assistant moved to kobikis/qbot (spec #275): the factory's UI keeps no
// page, API route or fake of its. Its old addresses answer 404 like any
// unknown one; the Brain's MCP server for Runs (/api/mcp) stays, and
// /api/fake-mcp/<host> came back as the factory's own test-only fake of MCP
// servers for Runs (spec #277), as did /api/connections/mcp/start and
// /api/connections/mcp/callback, an MCP connection's OAuth sign-in for Runs.

const GONE_PAGES = ["/assistant", "/assistant?tab=activity", "/settings/assistant"];

const GONE_ROUTES = [
  "/api/assistant/activity",
  "/api/assistant/facts",
  "/api/assistant/lists",
  "/api/assistant/memory",
  "/api/assistant/notes",
  "/api/connections/assistant-model",
  "/api/connections/github",
  "/api/connections/telegram",
  "/api/fake-github/api/user",
  "/api/fake-telegram",
];

test("the Assistant's pages are gone", async ({ page }) => {
  for (const path of GONE_PAGES) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
  }
});

test("the Assistant's API routes and fakes are gone", async ({ page }) => {
  for (const path of GONE_ROUTES) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }
});

test("the factory's own routes stay: its connections and the Brain's MCP server", async ({ page }) => {
  expect((await page.request.get("/api/connections/slack/owner")).status()).not.toBe(404);
  // The Brain's MCP server for Runs takes only its bearer token, not the owner's login.
  expect((await page.request.post("/api/mcp", { data: {} })).status()).toBe(401);
});

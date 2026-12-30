import { expect, request as playwrightRequest, test } from "@playwright/test";

// Agents in their sandboxes can reach this server (for the Brain's MCP
// server), so every page and route but /api/mcp needs the owner's login, and
// /api/mcp needs its own bearer token, which opens nothing else.

const MCP_TOKEN = process.env.SF_E2E_MCP_TOKEN!;

async function anonymous(baseURL: string | undefined) {
  return playwrightRequest.newContext({ ...(baseURL !== undefined && { baseURL }), storageState: { cookies: [], origins: [] } });
}

test("without the owner's login, commands, events and evidence are refused", async ({ baseURL }) => {
  const api = await anonymous(baseURL);
  const command = await api.post("/api/commands", { data: { type: "StartOrder", request: "Approve my own Gate", targetRepo: "kobikis/x" } });
  expect(command.status()).toBe(401);
  expect((await api.get("/api/events")).status()).toBe(401);
  expect((await api.get("/api/evidence/run-1/H1/screenshot.png")).status()).toBe(401);
  expect((await api.get("/api/fake-slack")).status()).toBe(401);
  expect((await api.get("/api/target-repo?input=~/PycharmProjects")).status()).toBe(401);
  const page = await api.get("/inbox", { maxRedirects: 0 });
  expect(page.status()).toBe(303);
  expect(page.headers().location).toContain("/login?next=%2Finbox");
  await api.dispose();
});

test("the Brain's MCP server needs its bearer token", async ({ baseURL }) => {
  const api = await anonymous(baseURL);
  const call = (headers: Record<string, string>) =>
    api.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", ...headers },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
  expect((await call({})).status()).toBe(401);
  expect((await call({ authorization: "Bearer not-the-token" })).status()).toBe(401);
  expect((await call({ authorization: `Bearer ${MCP_TOKEN}` })).status()).toBe(200);
  await api.dispose();
});

test("the MCP server's token can't send commands or read events", async ({ baseURL }) => {
  const api = await anonymous(baseURL);
  const headers = { authorization: `Bearer ${MCP_TOKEN}` };
  const command = await api.post("/api/commands", { headers, data: { type: "AbandonOrder", orderId: "o-1" } });
  expect(command.status()).toBe(401);
  expect((await api.get("/api/events", { headers })).status()).toBe(401);
  await api.dispose();
});

test("even with the owner's login, another origin's page changes nothing, and commands are JSON only", async ({ page }) => {
  const post = (headers: Record<string, string>) =>
    page.request.post("/api/commands", { headers, data: JSON.stringify({ type: "AbandonOrder", orderId: "no-such-order", from: "ui" }) });
  expect((await post({ "content-type": "application/json", "sec-fetch-site": "same-site" })).status()).toBe(403);
  expect((await post({ "content-type": "application/json", origin: "http://127.0.0.1:1" })).status()).toBe(403);
  expect((await post({ "content-type": "text/plain" })).status()).toBe(415);
  expect((await post({ "content-type": "application/json" })).status()).toBe(422);
});

test("the owner's session is an HttpOnly, SameSite=Strict cookie", async ({ context }) => {
  const [cookie] = await context.cookies();
  expect(cookie).toMatchObject({ name: "sf_owner", httpOnly: true, sameSite: "Strict" });
  expect(cookie!.value).not.toBe(process.env.SF_E2E_OWNER_TOKEN);
});

test("the tab icon is the factory's, on the login page too", async ({ baseURL }) => {
  const api = await anonymous(baseURL);
  const login = await (await api.get("/login")).text();
  const href = /<link rel="icon" href="([^"]+)"[^>]*type="image\/svg\+xml"/.exec(login)?.[1];
  expect(href).toMatch(/^\/icon\.svg/);
  const icon = await api.get(href!);
  expect(icon.status()).toBe(200);
  expect(icon.headers()["content-type"]).toContain("image/svg+xml");
  await api.dispose();
});

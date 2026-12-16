import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { envFileValues, requestDrain } from "./restart-drain.ts";

// `npm run restart:drain` sends Drain (or CancelDrain) to the factory's local API, logged in as the
// owner the way the browser is: with the session cookie made from FACTORY_OWNER_TOKEN. These tests
// run it against a stand-in server on loopback that records what it was sent.

interface Received {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly cookie: string | undefined;
  readonly contentType: string | undefined;
  readonly body: unknown;
}

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

async function body(request: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of request) text += chunk;
  return JSON.parse(text);
}

/** A stand-in for the factory's API: answers every command with `reply` and keeps what it got. */
async function factoryApi(reply: unknown, status = 200): Promise<{ port: number; received: Received[] }> {
  const received: Received[] = [];
  server = createServer(async (request, response) => {
    received.push({
      method: request.method,
      url: request.url,
      cookie: request.headers.cookie,
      contentType: request.headers["content-type"],
      body: await body(request),
    });
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no port");
  return { port: address.port, received };
}

const token = () => randomBytes(32).toString("hex");

describe("restart:drain", () => {
  it("sends Drain to the local API as the owner, and says what the factory waits for", async () => {
    const api = await factoryApi({ ok: true, drain: { since: "2026-12-12T10:00:00.000Z", runs: 2, assistantTasks: 1, localTests: 0, imageBuilds: 0, assistantActions: 0 } });
    const owner = token();

    const result = await requestDrain({ FACTORY_PORT: String(api.port), FACTORY_OWNER_TOKEN: owner });

    expect(api.received).toEqual([
      {
        method: "POST",
        url: "/api/commands",
        // The owner's session cookie: an HMAC keyed by the token, never the token itself.
        cookie: `sf_owner=${createHmac("sha256", owner).update("software-factory owner session v1").digest("hex")}`,
        contentType: "application/json",
        body: { type: "Drain", from: "cli" },
      },
    ]);
    expect(result).toEqual({
      ok: true,
      message: "Waiting for 2 Runs and 1 Assistant Task to finish, then the factory restarts. No new work starts meanwhile. Cancel with npm run restart:drain -- --cancel.",
    });
  });

  it("says the factory restarts now when nothing is at work", async () => {
    const api = await factoryApi({ ok: true, drain: { since: "2026-12-12T10:00:00.000Z", runs: 0, assistantTasks: 0, localTests: 0, imageBuilds: 0, assistantActions: 0, restarting: true } });

    expect(await requestDrain({ FACTORY_PORT: String(api.port) })).toEqual({
      ok: true,
      message: "Restarting: nothing is at work. The factory is back in about 10 seconds.",
    });
    // No token (loopback with canned agents): no cookie.
    expect(api.received[0]?.cookie).toBeUndefined();
  });

  it("cancels a drain with --cancel", async () => {
    const api = await factoryApi({ ok: true });

    expect(await requestDrain({ FACTORY_PORT: String(api.port) }, { cancel: true })).toEqual({ ok: true, message: "Restart cancelled: work starts again." });
    expect(api.received[0]?.body).toEqual({ type: "CancelDrain", from: "cli" });
  });

  it("passes on the factory's refusal", async () => {
    const api = await factoryApi({ ok: false, error: "This factory isn't running as the always-on service, so it can't restart itself." }, 422);

    expect(await requestDrain({ FACTORY_PORT: String(api.port) })).toEqual({
      ok: false,
      error: "This factory isn't running as the always-on service, so it can't restart itself.",
    });
  });

  it("says so when the factory doesn't answer", async () => {
    const api = await factoryApi({ ok: true });
    await new Promise((resolve) => server!.close(resolve));
    server = undefined;

    const result = await requestDrain({ FACTORY_PORT: String(api.port) });

    expect(result).toMatchObject({ ok: false, error: expect.stringContaining(`Couldn't reach the factory at http://127.0.0.1:${api.port}`) });
  });

  it("refuses a FACTORY_BIND the service would refuse, before sending anything", async () => {
    expect(await requestDrain({ FACTORY_BIND: "0.0.0.0" })).toMatchObject({ ok: false, error: expect.stringContaining("FACTORY_BIND=0.0.0.0 is not allowed") });
  });
});

describe("the env file restart:drain reads", () => {
  it("takes shell KEY=value lines, quoted or not, and skips comments", () => {
    expect(envFileValues(["# the factory", "FACTORY_PORT=3100", "export FACTORY_BIND='localhost'", 'FACTORY_OWNER_TOKEN="abc def"', "", "not a line"].join("\n"))).toEqual({
      FACTORY_PORT: "3100",
      FACTORY_BIND: "localhost",
      FACTORY_OWNER_TOKEN: "abc def",
    });
  });
});

describe("npm run restart:drain", () => {
  it("reads the owner's env file (SF_ENV_FILE) for the port and token, sends Drain, and prints what it waits for", async () => {
    const api = await factoryApi({ ok: true, drain: { since: "2026-12-12T10:00:00.000Z", runs: 1, assistantTasks: 0, localTests: 0, imageBuilds: 0, assistantActions: 0 } });
    const home = mkdtempSync(join(tmpdir(), "sf-restart-drain-"));
    const owner = token();
    const envFile = join(home, "env");
    writeFileSync(envFile, `FACTORY_BIND=localhost\nFACTORY_PORT=${api.port}\nFACTORY_OWNER_TOKEN=${owner}\n`);
    try {
      const repo = resolve(import.meta.dirname, "../../..");
      const { stdout } = await promisify(execFile)("npm", ["run", "--silent", "restart:drain"], {
        cwd: repo,
        // A throwaway HOME too, so the owner's real env file is never read.
        env: { ...process.env, HOME: home, SF_ENV_FILE: envFile, FACTORY_PORT: "1", FACTORY_OWNER_TOKEN: "" },
      });

      expect(stdout.trim()).toBe("Waiting for 1 Run to finish, then the factory restarts. No new work starts meanwhile. Cancel with npm run restart:drain -- --cancel.");
      expect(api.received).toMatchObject([{ url: "/api/commands", body: { type: "Drain", from: "cli" }, cookie: `sf_owner=${createHmac("sha256", owner).update("software-factory owner session v1").digest("hex")}` }]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

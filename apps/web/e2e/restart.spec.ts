import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Restarts the factory mid-Order. This test runs a second UI server of its own
// (the build the main one made), on fakes saved in a temp FACTORY_DATA_DIR,
// and kills it with SIGKILL, as a crash would. Its agents are canned: the PM
// grills for two rounds, then four Tickets, and the Implementer of "Saved
// settings" asks a Question first.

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

/** One life of the factory: a `next start` over the same data folder. */
class Factory {
  #process: ChildProcess | undefined;
  readonly url: string;

  constructor(
    readonly port: number,
    readonly dataDir: string,
  ) {
    this.url = `http://127.0.0.1:${port}`;
  }

  async start(): Promise<void> {
    this.#process = spawn(process.execPath, [NEXT_BIN, "start", "-H", "127.0.0.1", "--port", String(this.port)], {
      cwd: WEB_DIR,
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        FACTORY_DATA_DIR: this.dataDir,
        FACTORY_BRAIN_PATH: "",
        FACTORY_CODING_HOURS: "off",
        FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0",
        ASSISTANT_DATA_DIR: join(this.dataDir, "..", "assistant"),
        ASSISTANT_RUNTIME: "canned",
        FACTORY_FAKE_SLACK: "1",
        // The same owner token as the main server, so the saved login works here too.
        FACTORY_OWNER_TOKEN: process.env.SF_E2E_OWNER_TOKEN,
      },
    });
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(this.url)).ok;
          } catch {
            return false;
          }
        },
        { timeout: 60_000 },
      )
      .toBe(true);
  }

  /** Kills the whole server at once, with no chance to save anything. */
  crash(): void {
    const pid = this.#process?.pid;
    if (pid !== undefined) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    this.#process = undefined;
  }
}

function ticket(page: Page, title: string) {
  return page.getByRole("listitem").filter({ hasText: title });
}

function inboxCard(page: Page, request: string) {
  return page.getByRole("list", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: request });
}

let factory: Factory;

test.beforeEach(async () => {
  factory = new Factory(await freePort(), join(mkdtempSync(join(tmpdir(), "sf-e2e-restart-")), "state"));
  await factory.start();
});

test.afterEach(() => factory.crash());

test("a crash at the spec Gate and again mid-Building loses nothing: the Order goes on without duplicate Tickets", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const request = `Add a dark mode toggle ${randomUUID()}`;
  await page.goto(factory.url);
  await page.getByLabel("Request").fill(request);
  await page.getByLabel("Target Repo").fill("kobikis/example-app");
  await page.getByRole("button", { name: "Start Order" }).click();
  await page.getByRole("link", { name: request }).click();
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  const orderUrl = page.url();
  await page.getByLabel("Your answer").fill("1 yes, 2 yes");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByLabel("Your answer")).toHaveValue("");
  await page.getByLabel("Your answer").fill("1 an e2e test");
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByTestId("order-phase")).toHaveText("SpecGate");

  // Crash with the spec Gate open: after the restart the Gate is still in the Inbox.
  factory.crash();
  await factory.start();
  await page.goto(`${factory.url}/inbox`);
  await inboxCard(page, request).getByRole("button", { name: "Approve" }).click();
  await expect(inboxCard(page, request)).toHaveCount(0);

  // Crash while the first Ticket's Run is working: it is dispatched again, once.
  await page.goto(orderUrl);
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-state")).toHaveText("Running", { timeout: 15_000 });
  factory.crash();
  await factory.start();
  await page.goto(orderUrl);
  await expect(page.getByRole("heading", { level: 1, name: request })).toBeVisible();
  await expect(page.getByTestId("tickets-progress")).toHaveText(/of 4 done/);

  // The build goes on; the canned Question comes up and, answered, lets every Ticket finish.
  await expect(ticket(page, "Saved settings").getByTestId("ticket-state")).toHaveText("NeedsInfo", { timeout: 20_000 });
  await page.goto(`${factory.url}/inbox`);
  await inboxCard(page, request).getByLabel("Your answer").fill("Local storage.");
  await inboxCard(page, request).getByRole("button", { name: "Send answer" }).click();
  await page.goto(orderUrl);
  await expect(page.getByTestId("tickets-progress")).toHaveText("4 of 4 done", { timeout: 20_000 });
  await expect(page.getByTestId("order-phase")).toHaveText(/Verifying|MergeGate|Retro|Done/);
  await page.getByRole("tab", { name: /^Tickets/ }).click();
  await expect(ticket(page, "Walking skeleton").getByTestId("ticket-state")).toHaveText("Done");
});

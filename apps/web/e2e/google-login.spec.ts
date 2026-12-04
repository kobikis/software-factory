import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";

// Signing in with Google (README "Owner login"), on a fake Google
// (FACTORY_FAKE_GOOGLE_LOGIN=1), never the real one. The main e2e server has
// no Google client, so these tests run a second UI server of their own (the
// build the main one made) with a client and an allow-list. The fake's
// consent page is on the other loopback name (localhost), so coming back to
// 127.0.0.1 is a cross-site navigation, as it is from Google.

const WEB_DIR = resolve(import.meta.dirname, "..");
const NEXT_BIN = resolve(WEB_DIR, "../../node_modules/next/dist/bin/next");
const OWNER_TOKEN = process.env.SF_E2E_OWNER_TOKEN!;
// The session cookie the token login sets: an HMAC of the owner token (server/owner-auth.ts).
const OWNER_SESSION = createHmac("sha256", OWNER_TOKEN).update("software-factory owner session v1").digest("hex");
const REFUSED_ACCOUNT = "This Google account can't sign in to this factory.";
const FAILED = "Signing in with Google didn't work. Try again.";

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

let server: ChildProcess | undefined;
let factory: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(90_000);
  const port = await freePort();
  factory = `http://127.0.0.1:${port}`;
  const dataDir = join(mkdtempSync(join(tmpdir(), "sf-e2e-google-")), "state");
  server = spawn(process.execPath, [NEXT_BIN, "start", "-H", "127.0.0.1", "--port", String(port)], {
    cwd: WEB_DIR,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      FACTORY_DATA_DIR: dataDir,
      FACTORY_BRAIN_PATH: "",
      FACTORY_CODING_HOURS: "off",
      FACTORY_ASSISTANT_HEARTBEAT_MINUTES: "0",
      ASSISTANT_DATA_DIR: join(dataDir, "..", "assistant"),
      ASSISTANT_RUNTIME: "canned",
      // The same owner token as the main server, so both logins can be compared.
      FACTORY_OWNER_TOKEN: OWNER_TOKEN,
      FACTORY_FAKE_GOOGLE_LOGIN: "1",
      GOOGLE_LOGIN_CLIENT_ID: "e2e-client.apps.googleusercontent.com",
      GOOGLE_LOGIN_CLIENT_SECRET: "e2e-client-secret",
      FACTORY_ALLOWED_EMAILS: " Owner@Example.com , second-owner@example.org",
    },
  });
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(`${factory}/login`)).ok;
        } catch {
          return false;
        }
      },
      { timeout: 60_000 },
    )
    .toBe(true);
});

test.afterAll(() => {
  const pid = server?.pid;
  if (pid !== undefined) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

/** A browser with no login at all. */
async function anonymous(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  return { context, page: await context.newPage() };
}

async function ownerSession(context: BrowserContext): Promise<string | undefined> {
  return (await context.cookies(factory)).find((cookie) => cookie.name === "sf_owner")?.value;
}

/** From the login page through the fake Google's consent screen, as `email`. Returns Google's authorization request. */
async function signInWithGoogle(page: Page, email: string, options: { verified?: boolean; tamper?: string } = {}): Promise<URL> {
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  const authorization = new URL(page.url());
  await page.getByLabel("Email").fill(email);
  if (options.verified === false) await page.getByLabel("Google has verified this address").uncheck();
  if (options.tamper !== undefined) await page.getByLabel("Spoil the ID token").selectOption(options.tamper);
  await page.getByRole("button", { name: "Continue" }).click();
  return authorization;
}

test("an allowed, verified address signs in with Google and lands on the page it asked for", async ({ browser }) => {
  const { context, page } = await anonymous(browser);
  await page.goto(`${factory}/settings`);
  await expect(page).toHaveURL(`${factory}/login?next=%2Fsettings`);
  const authorization = await signInWithGoogle(page, "owner@example.com");

  // Google was asked for who the owner is and nothing more, with PKCE and a nonce, on another site.
  expect(authorization.host).not.toBe(new URL(factory).host);
  expect(authorization.searchParams.get("scope")).toBe("openid email");
  expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
  expect(authorization.searchParams.get("redirect_uri")).toBe(`${factory}/api/auth/google/callback`);
  for (const name of ["state", "nonce", "code_challenge"]) expect(authorization.searchParams.get(name)).toBeTruthy();

  await expect(page).toHaveURL(`${factory}/settings`);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  // The token login's own session cookie.
  expect(await ownerSession(context)).toBe(OWNER_SESSION);
  const cookies = await context.cookies(factory);
  expect(cookies.find((cookie) => cookie.name === "sf_owner")).toMatchObject({ httpOnly: true, sameSite: "Strict" });
  // The attempt is spent, and no Google token is kept.
  expect(cookies.map((cookie) => cookie.name)).toEqual(["sf_owner"]);
  await context.close();
});

test("a Google account that isn't on the list is refused with the neutral message, and no session", async ({ browser }) => {
  const { context, page } = await anonymous(browser);
  await page.goto(`${factory}/login?next=%2Finbox`);
  await signInWithGoogle(page, "stranger@example.com");
  await expect(page).toHaveURL(/\/login\?/);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(REFUSED_ACCOUNT);
  await expect(page.getByRole("main")).not.toContainText("owner@example.com");
  expect(await ownerSession(context)).toBeUndefined();
  // Trying again still goes where the owner was going.
  await signInWithGoogle(page, "second-owner@example.org");
  await expect(page).toHaveURL(`${factory}/inbox`);
  await context.close();
});

test("an address Google hasn't verified is refused with the same message", async ({ browser }) => {
  const { context, page } = await anonymous(browser);
  await page.goto(`${factory}/login`);
  await signInWithGoogle(page, "owner@example.com", { verified: false });
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(REFUSED_ACCOUNT);
  expect(await ownerSession(context)).toBeUndefined();
  await context.close();
});

test("a callback whose state was tampered with is refused", async ({ browser }) => {
  const { context, page } = await anonymous(browser);
  await page.goto(`${factory}/login`);
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  // Google sends back whatever state it was given: change it on the way.
  await page.locator("input[name=query]").evaluate((input: HTMLInputElement) => {
    const query = new URLSearchParams(input.value);
    query.set("state", "tampered-state-tampered-state-tampered-state");
    input.value = query.toString();
  });
  await page.getByLabel("Email").fill("owner@example.com");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(FAILED);
  expect(await ownerSession(context)).toBeUndefined();
  await context.close();
});

test("a callback this browser didn't start is refused: no attempt cookie, no session", async ({ browser }) => {
  // An attacker's own code and state, delivered to the owner's browser (login CSRF).
  const attacker = await anonymous(browser);
  await attacker.page.goto(`${factory}/login`);
  await attacker.page.getByRole("button", { name: "Sign in with Google" }).click();
  await attacker.page.getByLabel("Email").fill("owner@example.com");
  await attacker.page.route(`${factory}/api/auth/google/callback**`, (route) => route.abort());
  const callback = attacker.page.waitForRequest(`${factory}/api/auth/google/callback**`);
  await attacker.page.getByRole("button", { name: "Continue" }).click();
  const url = (await callback).url();
  await attacker.context.close();

  const victim = await anonymous(browser);
  await victim.page.goto(url);
  await expect(victim.page.getByRole("main").getByRole("alert")).toHaveText(FAILED);
  expect(await ownerSession(victim.context)).toBeUndefined();
  await victim.context.close();
});

for (const tamper of ["signature", "audience", "issuer", "expired", "nonce"]) {
  test(`an ID token with a spoiled ${tamper} is refused`, async ({ browser }) => {
    const { context, page } = await anonymous(browser);
    await page.goto(`${factory}/login`);
    await signInWithGoogle(page, "owner@example.com", { tamper });
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(FAILED);
    expect(await ownerSession(context)).toBeUndefined();
    await context.close();
  });
}

test("the return path can't send the owner to another site", async ({ browser }) => {
  for (const next of ["//evil.example.com/", "https://evil.example.com/", "/\\evil.example.com/"]) {
    const { context, page } = await anonymous(browser);
    await page.goto(`${factory}/login?${new URLSearchParams({ next })}`);
    await signInWithGoogle(page, "owner@example.com");
    await expect(page).toHaveURL(`${factory}/`);
    expect(await ownerSession(context)).toBe(OWNER_SESSION);
    await context.close();
  }
});

test("the owner token still logs in from the page, and sets the same session as Google", async ({ browser }) => {
  const { context, page } = await anonymous(browser);
  await page.goto(`${factory}/settings`);
  await expect(page.getByLabel("Owner token")).toHaveCount(0);
  await page.getByRole("link", { name: "Use the owner token instead" }).click();
  await page.getByLabel("Owner token").fill("not-the-token");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("That is not the owner token.");
  await page.getByLabel("Owner token").fill(OWNER_TOKEN);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(`${factory}/settings`);
  expect(await ownerSession(context)).toBe(OWNER_SESSION);
  await context.close();
});

test("the login page with Google has no serious accessibility violations in either theme, error included", async ({ browser }) => {
  const { context, page } = await anonymous(browser);
  await page.goto(`${factory}/login`);
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await page.goto(`${factory}/login?error=google-account`);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(REFUSED_ACCOUNT);
  await expectAccessibleInBothThemes(page);
  await page.goto(`${factory}/login?error=google`);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(FAILED);
  await expectAccessibleInBothThemes(page);
  await page.goto(`${factory}/login?with=token`);
  await expect(page.getByRole("link", { name: "Sign in with Google instead" })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await context.close();
});

test("without a Google client, the button is absent and the token login works as before", async ({ browser, baseURL }) => {
  // The main e2e server has no Google client.
  const context = await browser.newContext({ baseURL: baseURL!, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/login");
  await expect(page.getByLabel("Owner token")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Use the owner token instead" })).toHaveCount(0);
  // Its Google routes go nowhere.
  const start = await context.request.get("/api/auth/google/start?next=%2Fsettings", { maxRedirects: 0 });
  expect(start.status()).toBe(303);
  expect(new URL(start.headers().location!).pathname).toBe("/login");
  expect(start.headers()["set-cookie"] ?? "").not.toContain("sf_google_login");
  expect((await context.request.get("/api/fake-google/authorize", { maxRedirects: 0 })).status()).toBe(401);
  await context.close();
});

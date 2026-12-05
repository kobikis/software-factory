import { readFile } from "node:fs/promises";
import {
  FINISH_CHECK_HOOK,
  FINISH_CHECK_HOOK_PATH,
  FINISH_CHECK_SETTINGS,
  FINISH_CHECK_SETTINGS_PATH,
  SANDBOX_DOCKERFILE,
  SANDBOX_NPM_VERSION,
  SANDBOX_NPMRC,
  SANDBOX_NPMRC_PATH,
  SKILLS_PLUGIN,
} from "@software-factory/foreman";
import { describe, expect, it } from "vitest";

const DOCKERFILE = new URL("../sandbox/Dockerfile", import.meta.url);

describe("the factory's sandbox image", () => {
  it("is the template Onboarding gives every Target Repo", async () => {
    expect(await readFile(DOCKERFILE, "utf8")).toBe(SANDBOX_DOCKERFILE);
  });

  it("has Playwright with Chromium and its system libraries, as root, for the Verifier's throwaway scripts", () => {
    const lines = SANDBOX_DOCKERFILE.split("\n");
    const user = lines.findIndex((line) => line.startsWith("USER "));
    const playwright = lines.findIndex((line) => line.includes("playwright install --with-deps chromium"));

    expect(SANDBOX_DOCKERFILE).toMatch(/ENV PLAYWRIGHT_BROWSERS_PATH=\/ms-playwright/);
    expect(SANDBOX_DOCKERFILE).toMatch(/npm install -g playwright@\d+\.\d+\.\d+/);
    expect(playwright).toBeGreaterThan(-1);
    expect(playwright).toBeLessThan(user);
  });

  it("installs Matt Pocock's skills plugin for the agent user, after Claude Code", () => {
    const lines = SANDBOX_DOCKERFILE.split("\n");
    const claude = lines.findIndex((line) => line.includes("claude.ai/install.sh"));
    const plugin = lines.findIndex((line) => line.includes(`claude plugin install ${SKILLS_PLUGIN}@mattpocock`));
    const user = lines.findIndex((line) => line.startsWith("USER "));

    expect(SANDBOX_DOCKERFILE).toContain("claude plugin marketplace add mattpocock/skills");
    expect(user).toBeGreaterThan(-1);
    expect(claude).toBeGreaterThan(user);
    expect(plugin).toBeGreaterThan(claude);
  });

  it("strips every setuid and setgid bit after the last root install, before the agent user takes over, and fails the build if one is left", () => {
    const lines = SANDBOX_DOCKERFILE.split("\n");
    const user = lines.findIndex((line) => line.startsWith("USER "));
    const toolchain = lines.findIndex((line) => line.startsWith("# This repo's own toolchain"));
    const strip = lines.findIndex((line) => line.includes("-perm /6000") && line.includes("chmod a-s"));
    const installs = lines.flatMap((line, index) => (/apt-get install|npm install -g|playwright install/.test(line) ? [index] : []));

    expect(strip).toBeGreaterThan(-1);
    expect(strip).toBeGreaterThan(toolchain);
    expect(strip).toBeGreaterThan(Math.max(...installs));
    expect(strip).toBeLessThan(user);
    expect(lines[strip + 1]).toMatch(/test -z "\$\(find \/ -xdev -perm \/6000 -type f\)"/);
  });

  it("runs tini as PID 1, as `docker run --init` would, so the agent's orphaned processes are reaped", () => {
    const lines = SANDBOX_DOCKERFILE.trimEnd().split("\n");

    expect(SANDBOX_DOCKERFILE).toMatch(/apt-get install -y --no-install-recommends tini util-linux/);
    expect(lines.at(-1)).toBe('ENTRYPOINT ["/usr/bin/tini", "--", "sleep", "infinity"]');
  });

  it("gives the agent the repo's npm guards in its global npm config, as root, with an npm that knows them", async () => {
    const lines = SANDBOX_DOCKERFILE.split("\n");
    const user = lines.findIndex((line) => line.startsWith("USER "));
    const start = lines.findIndex((line) => new RegExp(`^COPY <<'(\\w+)' ${SANDBOX_NPMRC_PATH}$`).test(line));
    const end = lines.findIndex((line, index) => index > start && line === "SANDBOX_NPMRC");
    const upgrade = lines.findIndex((line) => /^RUN npm install -g npm@\d+\.\d+\.\d+$/.test(line));
    /** The settings an npmrc sets, without comments. */
    const settings = (npmrc: string) =>
      Object.fromEntries(
        npmrc
          .split("\n")
          .map((line) => /^([\w-]+)=(\S+)/.exec(line))
          .filter((match) => match !== null)
          .map((match) => [match[1], match[2]]),
      );
    const repoNpmrc = settings(await readFile(new URL("../../../.npmrc", import.meta.url), "utf8"));

    expect(SANDBOX_NPMRC_PATH).toBe("/usr/local/etc/npmrc");
    expect(start).toBeGreaterThan(-1);
    expect(lines.slice(start + 1, end).join("\n") + "\n").toBe(SANDBOX_NPMRC);
    expect(settings(SANDBOX_NPMRC)).toEqual({ "min-release-age": "3", "ignore-scripts": "true" });
    expect(settings(SANDBOX_NPMRC)).toEqual({ "min-release-age": repoNpmrc["min-release-age"], "ignore-scripts": repoNpmrc["ignore-scripts"] });
    expect(start).toBeLessThan(user);
    // Node 22's npm 10 doesn't know min-release-age (npm 11.10.0 added it).
    const [major, minor] = SANDBOX_NPM_VERSION.split(".").map(Number);
    expect(major! > 11 || (major === 11 && minor! >= 10)).toBe(true);
    expect(lines[upgrade]).toBe(`RUN npm install -g npm@${SANDBOX_NPM_VERSION}`);
    expect(upgrade).toBeLessThan(start);
  });

  it("bakes in the finish-check Stop hook as root, in managed settings a Target Repo's own settings can't disable", () => {
    const lines = SANDBOX_DOCKERFILE.split("\n");
    const user = lines.findIndex((line) => line.startsWith("USER "));
    /** The body of the `COPY <<NAME path` heredoc that writes `path`, and the line it starts on. */
    const heredoc = (path: string) => {
      const start = lines.findIndex((line) => new RegExp(`^COPY .*<<'?(\\w+)'? ${path}$`).test(line));
      const delimiter = /<<'?(\w+)'?/.exec(lines[start] ?? "")?.[1];
      const end = lines.findIndex((line, index) => index > start && line === delimiter);
      return { start, body: `${lines.slice(start + 1, end).join("\n")}\n` };
    };

    const hook = heredoc(FINISH_CHECK_HOOK_PATH);
    const settings = heredoc(FINISH_CHECK_SETTINGS_PATH);

    expect(SANDBOX_DOCKERFILE.split("\n")[0]).toBe("# syntax=docker/dockerfile:1");
    expect(hook.body).toBe(FINISH_CHECK_HOOK);
    expect(settings.body).toBe(FINISH_CHECK_SETTINGS);
    expect(FINISH_CHECK_SETTINGS_PATH).toBe("/etc/claude-code/managed-settings.json");
    expect(hook.start).toBeGreaterThan(-1);
    expect(hook.start).toBeLessThan(user);
    expect(settings.start).toBeGreaterThan(-1);
    expect(settings.start).toBeLessThan(user);
  });
});

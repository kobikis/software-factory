import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  FINISH_CHECK_HOOK_PATH,
  FINISH_CHECK_SETTINGS,
  FINISH_CHECK_SETTINGS_PATH,
  isShortFormDockerfile,
  SANDBOX_DOCKERFILE,
  SANDBOX_NPM_GUARDS,
  SANDBOX_NPM_VERSION,
  SANDBOX_NPMRC,
  SANDBOX_NPMRC_PATH,
  SHORT_FORM_DOCKERFILE_EXAMPLE,
  SKILLS_PLUGIN,
} from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { BASE_CONTEXT_HOOK, factoryLastStage } from "./sandbox-images.ts";

/** The factory's own sandbox definition: the Base image every Target Repo's image is built on (ADR-0018). */
const BASE = readFileSync(new URL("../sandbox/Dockerfile", import.meta.url), "utf8");
const REFERENCE = new URL("../../../docs/reference.md", import.meta.url);

/** The lines that aren't a `RUN` step (or its continuation), nor the template's commented-out placeholder for one. */
function withoutSteps(dockerfile: string): string[] {
  return dockerfile.split("\n").filter((line) => !/^(RUN |  |# RUN |#   )/.test(line));
}

describe("Onboarding's .sandcastle/Dockerfile template", () => {
  it("is the documented short form: the example's lines, with placeholders where the example has its steps", () => {
    expect(isShortFormDockerfile(SANDBOX_DOCKERFILE)).toBe(true);
    expect(withoutSteps(SANDBOX_DOCKERFILE)).toEqual(withoutSteps(SHORT_FORM_DOCKERFILE_EXAMPLE));
    expect(SANDBOX_DOCKERFILE).toMatch(/^# RUN apt-get update/m);
    expect(SANDBOX_DOCKERFILE.trimEnd().split("\n").filter((line) => /^[A-Z]/.test(line)).at(-1)).toBe("USER agent");
  });

  it("matches the short form docs/reference.md shows", async () => {
    const reference = await readFile(REFERENCE, "utf8");
    const section = reference.slice(reference.indexOf("#### A repo's `.sandcastle/Dockerfile`: the short form"));
    const block = /```dockerfile\n([\s\S]*?)```/.exec(section)?.[1];

    expect(block).toBe(SHORT_FORM_DOCKERFILE_EXAMPLE);
  });

  it("carries none of the factory's machinery: the Base image has it", () => {
    for (const machinery of [FINISH_CHECK_HOOK_PATH, FINISH_CHECK_SETTINGS_PATH, SANDBOX_NPMRC_PATH, "claude.ai/install.sh", SKILLS_PLUGIN, "-perm /6000", "ENTRYPOINT", "node:22"]) {
      expect(SANDBOX_DOCKERFILE).not.toContain(machinery);
    }
  });
});

describe("the factory's last stage and the Base image", () => {
  const stage = factoryLastStage("software-factory-sandbox:0123456789ab");
  const baseLines = BASE.split("\n");

  it("ends as the Base image's agent user, by the same uid and gid build args", () => {
    const baseUser = baseLines.filter((line) => line.startsWith("USER ")).at(-1);

    expect(baseUser).toBe("USER ${AGENT_UID}:${AGENT_GID}");
    expect(stage.trimEnd().split("\n").at(-1)).toBe(baseUser);
    for (const arg of ["AGENT_UID", "AGENT_GID"]) {
      expect(BASE).toMatch(new RegExp(`^ARG ${arg}=\\d+$`, "m"));
      expect(stage).toMatch(new RegExp(`^ARG ${arg}$`, "m"));
    }
  });

  it("checks the user the Base image names agent, which the short form switches back to", () => {
    expect(BASE).toMatch(/usermod .* -l agent node$/m);
    expect(stage).toContain('test "$(id -u agent):$(id -g agent)" = "$AGENT_UID:$AGENT_GID"');
    expect(SHORT_FORM_DOCKERFILE_EXAMPLE).toMatch(/^USER agent$/m);
  });

  it("checks the finish-check hook and the managed settings where the Base image writes them, with their folders", () => {
    const checked = /for path in ([^;]+); do/.exec(stage)?.[1]?.split(" ");

    expect(checked).toEqual(["/opt/factory", FINISH_CHECK_HOOK_PATH, "/etc/claude-code", FINISH_CHECK_SETTINGS_PATH]);
    for (const path of [FINISH_CHECK_HOOK_PATH, FINISH_CHECK_SETTINGS_PATH]) {
      expect(baseLines.some((line) => new RegExp(`^COPY (?:<<'\\w+'|--chmod=644 \\S+) ${path}$`).test(line))).toBe(true);
      expect(checked).toContain(path.slice(0, path.lastIndexOf("/")));
    }
  });

  it("checks the commands the factory starts against the record the Base image makes of them, after its last install", () => {
    const lines = BASE.split("\n");
    const record = lines.findIndex((line) => line.includes("> /opt/factory/commands"));
    const recorded = /for name in ([^;]+); do/.exec(BASE)?.[1]?.split(" ");
    const lastInstall = Math.max(...lines.flatMap((line, index) => (/claude\.ai\/install\.sh|claude plugin install|apt-get install|npm install -g/.test(line) ? [index] : [])));
    const pathSet = lines.findLastIndex((line) => /^ENV PATH=/.test(line));

    expect(recorded).toEqual(["claude", "codex", "node", "setpriv", "tini"]);
    expect(record).toBeGreaterThan(lastInstall);
    expect(record).toBeGreaterThan(pathSet);
    // As root, so the agent can't change the record, then back to the agent.
    expect(lines.slice(0, record).filter((line) => line.startsWith("USER ")).at(-1)).toBe("USER root");
    expect(lines.slice(record).find((line) => line.startsWith("USER "))).toBe("USER ${AGENT_UID}:${AGENT_GID}");
    expect(stage).toContain("done < /tmp/factory-base/opt/factory/commands");
  });

  it("puts back what the Base image leaves unset that changes how node, claude and the shells start", () => {
    const reset = /^ENV (.*)$/m.exec(stage)?.[1]?.split(" ");

    expect(reset).toEqual(["NODE_OPTIONS=", "LD_PRELOAD=", "LD_AUDIT=", "BASH_ENV="]);
    for (const name of ["NODE_OPTIONS", "LD_PRELOAD", "LD_AUDIT", "BASH_ENV"]) expect(BASE).not.toMatch(new RegExp(`^ENV .*\\b${name}=`, "m"));
    expect(BASE).not.toContain("ld.so.preload");
  });

  it("strips setuid and setgid bits again exactly as the Base image's hardening does", () => {
    const strip = (dockerfile: string) => {
      const lines = dockerfile.split("\n");
      const start = lines.findIndex((line) => line.includes("-perm /6000") && line.includes("chmod a-s"));
      return lines.slice(start, start + 2).join("\n");
    };

    expect(strip(stage)).toContain("find / -xdev -perm /6000 -type f -exec chmod a-s {} +");
    expect(strip(stage)).toBe(strip(BASE));
  });
});

describe("the factory's sandbox base image", () => {
  it("has Playwright with Chromium and its system libraries, as root, for the Verifier's throwaway scripts", () => {
    const lines = BASE.split("\n");
    const user = lines.findIndex((line) => line.startsWith("USER "));
    const playwright = lines.findIndex((line) => line.includes("playwright install --with-deps chromium"));

    expect(BASE).toMatch(/ENV PLAYWRIGHT_BROWSERS_PATH=\/ms-playwright/);
    expect(BASE).toMatch(/npm install -g playwright@\d+\.\d+\.\d+/);
    expect(playwright).toBeGreaterThan(-1);
    expect(playwright).toBeLessThan(user);
  });

  it("installs Matt Pocock's skills plugin for the agent user, after Claude Code", () => {
    const lines = BASE.split("\n");
    const claude = lines.findIndex((line) => line.includes("claude.ai/install.sh"));
    const plugin = lines.findIndex((line) => line.includes(`claude plugin install ${SKILLS_PLUGIN}@mattpocock`));
    const user = lines.findIndex((line) => line.startsWith("USER "));

    // Both at one exact version, so a build never brings in something nobody chose.
    expect(BASE).toMatch(/claude\.ai\/install\.sh \| bash -s \d+\.\d+\.\d+\n/);
    expect(BASE).toMatch(/fetch .*https:\/\/github\.com\/mattpocock\/skills [0-9a-f]{40} /);
    expect(user).toBeGreaterThan(-1);
    expect(claude).toBeGreaterThan(user);
    expect(plugin).toBeGreaterThan(claude);
  });

  it("strips every setuid and setgid bit after the last root install, before the agent user takes over, and fails the build if one is left", () => {
    const lines = BASE.split("\n");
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
    const lines = BASE.trimEnd().split("\n");

    expect(BASE).toMatch(/apt-get install -y --no-install-recommends tini util-linux/);
    expect(lines.at(-1)).toBe('ENTRYPOINT ["/usr/bin/tini", "--", "sleep", "infinity"]');
  });

  it("gives the agent the repo's npm guards in its global npm config, as root, with an npm that knows them", async () => {
    const lines = BASE.split("\n");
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
    expect(BASE).toContain(SANDBOX_NPM_GUARDS);
  });

  it("bakes in the finish-check Stop hook as root, in managed settings a Target Repo's own settings can't disable", () => {
    const lines = BASE.split("\n");
    const user = lines.findIndex((line) => line.startsWith("USER "));
    /** The body of the `COPY <<NAME path` heredoc that writes `path`, and the line it starts on. */
    const heredoc = (path: string) => {
      const start = lines.findIndex((line) => new RegExp(`^COPY .*<<'?(\\w+)'? ${path}$`).test(line));
      const delimiter = /<<'?(\w+)'?/.exec(lines[start] ?? "")?.[1];
      const end = lines.findIndex((line, index) => index > start && line === delimiter);
      return { start, body: `${lines.slice(start + 1, end).join("\n")}\n` };
    };

    // The hook is no copy kept in this file: the factory bundles it from the Foreman's source into the build context.
    const hook = lines.findIndex((line) => line === `COPY --chmod=644 ${BASE_CONTEXT_HOOK} ${FINISH_CHECK_HOOK_PATH}`);
    const settings = heredoc(FINISH_CHECK_SETTINGS_PATH);

    expect(BASE.split("\n")[0]).toBe("# syntax=docker/dockerfile:1");
    expect(heredoc(FINISH_CHECK_HOOK_PATH).start).toBe(-1);
    expect(BASE).not.toContain("Bundled from packages/foreman/src/");
    expect(settings.body).toBe(FINISH_CHECK_SETTINGS);
    expect(FINISH_CHECK_SETTINGS_PATH).toBe("/etc/claude-code/managed-settings.json");
    expect(hook).toBeGreaterThan(-1);
    expect(hook).toBeLessThan(user);
    expect(settings.start).toBeGreaterThan(-1);
    expect(settings.start).toBeLessThan(user);
  });

  it("makes the hook's folder traversable before copying the hook in, since COPY --chmod gives the folders it creates the file's mode", () => {
    const lines = BASE.split("\n");
    const folder = FINISH_CHECK_HOOK_PATH.slice(0, FINISH_CHECK_HOOK_PATH.lastIndexOf("/"));
    const made = lines.findIndex((line) => line.startsWith("RUN ") && line.includes(`install -d -m 755 ${folder}`));
    const hook = lines.findIndex((line) => line === `COPY --chmod=644 ${BASE_CONTEXT_HOOK} ${FINISH_CHECK_HOOK_PATH}`);

    expect(made).toBeGreaterThan(-1);
    expect(made).toBeLessThan(hook);
  });
});

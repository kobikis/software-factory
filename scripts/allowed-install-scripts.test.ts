import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allowedInstallScripts } from "./allowed-install-scripts.ts";

const run = promisify(execFile);
const REPO_NPMRC = fileURLToPath(new URL("../.npmrc", import.meta.url));
const INSTALL_SCRIPTS = fileURLToPath(new URL("./allowed-install-scripts.ts", import.meta.url));

describe("allowedInstallScripts", () => {
  it("lists the packages .npmrc allows to run install scripts, skipping comments", () => {
    const npmrc = [
      "# allow-scripts[]=commented-out",
      "ignore-scripts=true",
      "allow-scripts[]=sharp   # libvips binding",
      "allow-scripts[] = @parcel/watcher",
      "; allow-scripts[]=also-commented",
      "allow-scripts=bcrypt,canvas",
    ].join("\n");

    expect(allowedInstallScripts(npmrc)).toEqual(["sharp", "@parcel/watcher", "bcrypt", "canvas"]);
  });

  it("allows none in the repo today", async () => {
    expect(allowedInstallScripts(await readFile(REPO_NPMRC, "utf8"))).toEqual([]);
  });
});

/**
 * A throwaway project with the repo's .npmrc and two local dependencies whose install scripts would
 * leave a marker file in the project. Only npm, local tarballs and a temp cache: no registry.
 */
describe("the repo's npm settings", () => {
  let dir: string;
  let project: string;
  /** Only the project's .npmrc counts: no user config, and no npm_config_* from the npm running Vitest. */
  const env = () => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key))),
    npm_config_userconfig: join(dir, "no-user-npmrc"),
    npm_config_cache: join(dir, "cache"),
  });
  const npm = (args: string[]) => run("npm", args, { cwd: project, env: env() });
  const ran = (name: string) => existsSync(join(project, `${name}-ran`));

  /** Packs a dependency whose `script` lifecycle script writes `<name>-ran` into the installing project. */
  async function dependency(name: string, script: string) {
    const source = join(dir, name);
    await mkdir(source);
    const write = `node -e "require('fs').writeFileSync(require('path').join(process.env.INIT_CWD, '${name}-ran'), '')"`;
    await writeFile(join(source, "package.json"), JSON.stringify({ name, version: "1.0.0", scripts: { [script]: write } }));
    await run("npm", ["pack", "--ignore-scripts", "--pack-destination", dir], { cwd: source });
    return `file:${join(dir, `${name}-1.0.0.tgz`)}`;
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "sf-npm-settings-"));
    project = join(dir, "project");
    await mkdir(project);
    const dependencies = {
      "sneaky-postinstall": await dependency("sneaky-postinstall", "postinstall"),
      "sneaky-preinstall": await dependency("sneaky-preinstall", "preinstall"),
      "native-module": await dependency("native-module", "install"),
    };
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "project", private: true, dependencies }));
    await copyFile(REPO_NPMRC, join(project, ".npmrc"));
  }, 60_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("don't run a dependency's install scripts, with npm install or npm ci", async () => {
    await npm(["install", "--no-audit", "--no-fund"]);
    expect(ran("sneaky-postinstall")).toBe(false);
    expect(ran("sneaky-preinstall")).toBe(false);
    expect(ran("native-module")).toBe(false);

    await npm(["ci", "--no-audit", "--no-fund"]);
    expect(ran("sneaky-postinstall")).toBe(false);
    expect(ran("sneaky-preinstall")).toBe(false);
    expect(ran("native-module")).toBe(false);
  }, 60_000);

  it("run the install scripts of allowed packages only, when the allowed-install-scripts step rebuilds them", async () => {
    await writeFile(join(project, ".npmrc"), `${await readFile(REPO_NPMRC, "utf8")}\nallow-scripts[]=native-module\n`);
    await npm(["ci", "--no-audit", "--no-fund"]);
    expect(ran("native-module")).toBe(false);

    await run(process.execPath, [INSTALL_SCRIPTS], { cwd: project, env: env() });

    expect(ran("native-module")).toBe(true);
    expect(ran("sneaky-postinstall")).toBe(false);
    expect(ran("sneaky-preinstall")).toBe(false);
  }, 60_000);

  it("are settings this npm knows: a 3-day minimum release age and no install scripts", async () => {
    const { stdout } = await npm(["config", "list", "--json"]);
    const config = JSON.parse(stdout);
    expect(config["min-release-age"]).toBe(3);
    expect(config["ignore-scripts"]).toBe(true);

    const { stderr } = await npm(["install", "--no-audit", "--no-fund"]);
    expect(stderr).not.toMatch(/unknown (project )?config/i);
  }, 60_000);
});

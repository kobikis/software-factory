import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { envWithFile } from "./env-file.ts";

// Made-up files only: the owner's own is never read here.
let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sf-env-file-"));
  file = join(root, "env");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Every way a value may be written that a line-by-line reader gets wrong. */
const EVERY_WAY = String.raw`# the factory
FACTORY_BIND=localhost
export FACTORY_PORT='3100'
  INDENTED=yes
QUOTED="two words"
SINGLE='$HOME stays'
EMPTY=
HOME_PATH=$HOME/brain
BRACES="${"${HOME}"}/state"
TILDE=~/repos
QUOTED_TILDE="~/repos"
FALLBACK=${"${NOT_SET:-the default}"}
OF_ANOTHER="$FACTORY_PORT/x"
OF_THE_SHELL=$GREETING
COMMENTED=opus # the big one
HASH="a#b"
ESCAPED="a \"quoted\" \$word"
JOINED=one"two"'three'
COMMAND=$(echo made up)
TWO=1 LINES=2
LONG="first
second"
LATER=1
LATER=2
if [ -n "$LATER" ]; then CONDITIONAL=on; fi
unset GONE
echo "something the file prints"
`;

describe("the owner's env file", () => {
  it("gives the values run.sh starts the factory with", () => {
    writeFileSync(file, EVERY_WAY);
    const [next, seen] = [join(root, "next"), join(root, "seen")];
    writeFileSync(next, `#!/bin/sh\n/usr/bin/env -0 > "${seen}"\n`);
    chmodSync(next, 0o755);
    const env = { PATH: process.env.PATH, HOME: join(root, "home"), GREETING: "hello there", GONE: "still here", SF_ENV_FILE: file, SF_NEXT_BIN: next };
    const started = spawnSync(resolve(import.meta.dirname, "../bin/run.sh"), { env, encoding: "utf8" });
    expect(started.status, started.stderr).toBe(0);
    const factory = Object.fromEntries(
      readFileSync(seen, "utf8")
        .split("\0")
        .filter((line) => line !== "")
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );

    const values = envWithFile(env);

    const named = [...EVERY_WAY.matchAll(/([A-Z_]+)=/g)].map(([, name]) => name!);
    expect(named.length).toBeGreaterThan(20);
    for (const name of [...named, "GONE", "HOME", "PATH"]) expect([name, values[name]]).toEqual([name, factory[name]]);
    // And they are what was meant.
    expect(values).toMatchObject({ HOME_PATH: join(root, "home", "brain"), TILDE: join(root, "home", "repos"), QUOTED_TILDE: "~/repos", COMMENTED: "opus", LONG: "first\nsecond", FALLBACK: "the default" });
    expect("GONE" in values).toBe(false);
  });

  it("wins over the shell, whose variables stay, but for those that only the file may set", () => {
    writeFileSync(file, "FACTORY_PORT=1\nTOKEN_A=${TOKEN_A:-none}\n");
    const shell = { SF_ENV_FILE: file, FACTORY_PORT: "2", OTHER: "kept", "npm.odd-name": "kept too", TOKEN_A: "the shell's", TOKEN_B: "the shell's" };

    expect(envWithFile(shell, ["TOKEN_A", "TOKEN_B"])).toEqual({ SF_ENV_FILE: file, FACTORY_PORT: "1", OTHER: "kept", "npm.odd-name": "kept too", TOKEN_A: "none" });
  });

  it("is only the shell's variables when there is no file", () => {
    expect(envWithFile({ SF_ENV_FILE: join(root, "nothing"), OTHER: "kept" })).toEqual({ SF_ENV_FILE: join(root, "nothing"), OTHER: "kept" });
  });

  it.each([
    ["a line that isn't an assignment", "FINE=1\nTOKEN=made-up secret-part\n", /line 2/],
    ["a variable no one set", "TOKEN=$secret_part\n", /line 1/],
    ["a quote that isn't closed", 'TOKEN="secret_part\n', /can't be read/],
    ["an exit", "TOKEN=secret_part\nexit 0\n", /can't be read/],
  ])("is refused with %s, as run.sh would fail on it, without a word of what it holds", (_what, text, said) => {
    writeFileSync(file, text);

    let message = "";
    try {
      envWithFile({ SF_ENV_FILE: file, PATH: process.env.PATH });
    } catch (error) {
      message = `${String(error)} ${JSON.stringify(error, Object.getOwnPropertyNames(error))}`;
    }

    expect(message).toMatch(said);
    expect(message).toContain(file);
    expect(message).not.toMatch(/secret.part/);
  });
});

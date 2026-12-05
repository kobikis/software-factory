// Runs the install scripts of the packages .npmrc allows, and no others (README "Supply-chain guards").
// The repo's .npmrc sets ignore-scripts=true, so `npm install` and `npm ci` run no dependency's
// install scripts, nor the root's own postinstall: run this after installing (`npm run allowed-install-scripts`;
// `make install` and CI do).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The packages named by `allow-scripts` lines in an .npmrc, in order. Comments (`#` or `;`) don't count. */
export function allowedInstallScripts(npmrc: string): string[] {
  return npmrc.split("\n").flatMap((line) => {
    const value = /^\s*allow-scripts(?:\[\])?\s*=(.*)$/.exec(line)?.[1];
    if (value === undefined) return [];
    return value
      .replace(/\s[#;].*$/, "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
  });
}

if (import.meta.main) {
  const allowed = allowedInstallScripts(readFileSync(join(process.cwd(), ".npmrc"), "utf8"));
  if (allowed.length === 0) {
    console.log("No package is allowed to run install scripts (allow-scripts in .npmrc): nothing to rebuild.");
  } else {
    console.log(`Running the install scripts of ${allowed.join(", ")} (allow-scripts in .npmrc)`);
    const npm = spawnSync("npm", ["rebuild", "--ignore-scripts=false", ...allowed], { stdio: "inherit" });
    process.exitCode = npm.status ?? 1;
  }
}

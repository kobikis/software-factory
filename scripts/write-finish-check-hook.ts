// Writes the finish-check hook into the Base image's Dockerfile (`npm run sandbox:hook`), bundled from the Foreman's
// own source (packages/foreman/src/finish-check-hook-script.ts). Run it after changing the hook or what it imports
// (the Diff check, the evidence-map parser); sandbox-image.test.ts fails until the Dockerfile has it.
import { readFileSync, writeFileSync } from "node:fs";
import { finishCheckHookScript } from "@software-factory/foreman/finish-check-hook-script";

const DOCKERFILE = new URL("../packages/agent-runner-sandcastle/sandbox/Dockerfile", import.meta.url);
const OPEN = "COPY <<'FINISH_CHECK_HOOK' /opt/factory/finish-check.mjs\n";
const CLOSE = "\nFINISH_CHECK_HOOK\n";

const dockerfile = readFileSync(DOCKERFILE, "utf8");
const start = dockerfile.indexOf(OPEN);
const end = dockerfile.indexOf(CLOSE, start);
if (start === -1 || end === -1) throw new Error("The Base image's Dockerfile has no finish-check hook heredoc to write.");
const written = `${dockerfile.slice(0, start + OPEN.length)}${finishCheckHookScript().replace(/\n$/, "")}${dockerfile.slice(end)}`;
writeFileSync(DOCKERFILE, written);
console.log(written === dockerfile ? "The Base image's finish-check hook is up to date." : "Wrote the finish-check hook into the Base image's Dockerfile.");

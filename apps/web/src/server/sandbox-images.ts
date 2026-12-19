import { dockerSandboxImagesFromEnv } from "@software-factory/agent-runner-sandcastle";
import type { SandboxImages } from "@software-factory/foreman";
import { FakeSandboxImages } from "@software-factory/foreman/fakes";
import { access } from "node:fs/promises";

type Env = Readonly<Record<string, string | undefined>>;

/** How long the fake's failing build takes: long enough for the server's Surfaces (Slack) to be up when it fails, as with a real build. */
export const FAKE_FAILING_BUILD_MS = 2_000;

/** How long each of the fake's Repo image builds takes with `fail-repo-once`, so a page can be seen following one. */
export const FAKE_REPO_BUILD_MS = 1_500;

/**
 * The sandbox images the Foreman's Runs start in (ADR-0018): with real agents,
 * built with docker, each build's log kept under `dataDir/sandbox-images`;
 * with pretend agents, the fake's, already built. For the e2e tests,
 * FACTORY_FAKE_SANDBOX_BUILD=fail-once makes the fake's base image missing
 * at start and its first build fail with a canned log, after a moment, so
 * the Inbox opens a failed build's item; Retry then builds it. With
 * `fail-repo-twice`, the first two Repo image builds fail that way (a repo
 * gets a Dockerfile from FACTORY_FAKE_REPO_DOCKERFILES), so both of a repo's
 * item's buttons can be tried: Retry fails again, Use the base image goes on.
 * With `fail-repo-once`, only the first fails, and each later Repo image
 * build takes a moment, so the Target Repo page's Rebuild can be followed.
 * With `hold`, the base image is missing at start and its build finishes only
 * once FACTORY_FAKE_SANDBOX_HOLD_FILE exists, so a test decides how long the
 * factory has work in flight (Restart when idle).
 */
export function sandboxImagesFromEnv(env: Env, dataDir: string): SandboxImages {
  if (env.FACTORY_AGENT_RUNNER === "sandcastle") return dockerSandboxImagesFromEnv(env, dataDir);
  const images = new FakeSandboxImages();
  const build = env.FACTORY_FAKE_SANDBOX_BUILD?.trim();
  if (build === "fail-once") {
    images.built = false;
    images.failNext({ afterMs: FAKE_FAILING_BUILD_MS });
  }
  if (build === "fail-repo-once") {
    images.failNextRepo({ afterMs: FAKE_FAILING_BUILD_MS });
    images.repoBuildMs = FAKE_REPO_BUILD_MS;
  }
  const holdFile = env.FACTORY_FAKE_SANDBOX_HOLD_FILE?.trim();
  if (build === "hold" && holdFile) {
    images.built = false;
    images.outcomes.push(async () => {
      await untilExists(holdFile);
      return { ok: true, image: images.baseImage };
    });
  }
  if (build === "fail-repo-twice") {
    images.failNextRepo({ afterMs: FAKE_FAILING_BUILD_MS });
    images.failNextRepo({ afterMs: FAKE_FAILING_BUILD_MS });
  }
  return images;
}

/** Resolves once `path` exists, looking every 100 ms. */
async function untilExists(path: string): Promise<void> {
  for (;;) {
    try {
      await access(path);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

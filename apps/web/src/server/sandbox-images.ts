import { dockerSandboxImagesFromEnv } from "@software-factory/agent-runner-sandcastle";
import type { SandboxImages } from "@software-factory/foreman";
import { FakeSandboxImages } from "@software-factory/foreman/fakes";

type Env = Readonly<Record<string, string | undefined>>;

/** How long the fake's failing build takes: long enough for the server's Surfaces (Slack) to be up when it fails, as with a real build. */
export const FAKE_FAILING_BUILD_MS = 2_000;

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
 */
export function sandboxImagesFromEnv(env: Env, dataDir: string): SandboxImages {
  if (env.FACTORY_AGENT_RUNNER === "sandcastle") return dockerSandboxImagesFromEnv(env, dataDir);
  const images = new FakeSandboxImages();
  const build = env.FACTORY_FAKE_SANDBOX_BUILD?.trim();
  if (build === "fail-once") {
    images.built = false;
    images.failNext({ afterMs: FAKE_FAILING_BUILD_MS });
  }
  if (build === "fail-repo-twice") {
    images.failNextRepo({ afterMs: FAKE_FAILING_BUILD_MS });
    images.failNextRepo({ afterMs: FAKE_FAILING_BUILD_MS });
  }
  return images;
}

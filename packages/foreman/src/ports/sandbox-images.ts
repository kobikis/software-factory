/**
 * Builds and finds the sandbox images Runs work in (ADR-0018). The factory
 * owns the Base image, built from its own definition and tagged by a hash of
 * it (`software-factory-sandbox:<hash>`), so a changed definition is a new
 * tag and an unchanged one is reused. Builds go one at a time, each stopped
 * after 20 minutes, with an environment holding none of the factory's
 * secrets; the last build's log is kept on disk.
 *
 * The real one shells out to `docker build`; tests and pretend agents use
 * `FakeSandboxImages`.
 */
export interface SandboxImages {
  /**
   * The Base image's tag when it is already built for the factory's current
   * definition, else undefined. Quick (one look at Docker's images), never
   * builds: the Foreman asks it at start so Runs needn't wait for a build that
   * isn't needed.
   */
  builtBase(): Promise<string | undefined>;
  /**
   * Builds the Base image unless an image with its hash exists, through the
   * one-at-a-time queue. Resolves with the tag, or with how the build failed;
   * never rejects for a failed build.
   */
  ensureBase(): Promise<SandboxImageBuild>;
  /**
   * The Repo image's tag when it is already built for this Dockerfile on this
   * Base image, else undefined. Quick (a look at Docker's images, not through
   * the queue), never builds: the Foreman asks it just before a Run of the repo.
   */
  builtRepo(request: RepoImageRequest): Promise<string | undefined>;
  /**
   * Builds the Repo image unless an image with its tag exists, through the
   * same one-at-a-time queue as the Base image: the Dockerfile alone in its
   * build context, with `--build-arg FACTORY_BASE_IMAGE=<baseImage>`. Its tag
   * is `sandcastle:<owner>-<name>-<hash>`, the hash of the Dockerfile and the
   * Base image's id, so a changed Dockerfile or a new Base image is a new
   * tag. The factory's last stage is added after the repo's own steps (setuid
   * bits stripped, the hook and managed settings checked, `USER agent`), and
   * a Dockerfile not in the short form is refused without building. The last
   * build's log is kept per repo. Never rejects for a failed build.
   */
  ensureRepo(request: RepoImageRequest, options?: RepoImageBuildOptions): Promise<SandboxImageBuild>;
  /**
   * Removes the Base image's tags (no `targetRepo`), or the repo's Repo image
   * tags, all but `keep`, through the same queue: the factory keeps the
   * current and previous image of each. An image a container still uses stays.
   * Never rejects: what couldn't be removed is only logged.
   */
  pruneImages(request: PruneImagesRequest): Promise<void>;
  /** The last build log of the repo's image (no `targetRepo`: the Base image's), or undefined when none was kept. */
  buildLog(targetRepo?: string): Promise<string | undefined>;
}

/** How a Repo image build goes. */
export interface RepoImageBuildOptions {
  /**
   * Build it again even when its tag exists, without Docker's layer cache, as
   * the Target Repo page's Rebuild asks: the image the tag named before is removed.
   */
  readonly rebuild?: boolean;
}

/** Which images to clean up: the Base image's, or a repo's, all but the ones kept. */
export interface PruneImagesRequest {
  /** The repo whose Repo images go; undefined for the Base image's. */
  readonly targetRepo?: string;
  /** The tags that stay: the current and the previous one. */
  readonly keep: readonly string[];
}

/** A Target Repo's image to find or build: its `.sandcastle/Dockerfile`, read from its default branch, on the Base image. */
export interface RepoImageRequest {
  readonly targetRepo: string;
  /** The text of `.sandcastle/Dockerfile` on the repo's default branch. */
  readonly dockerfile: string;
  /** The Base image's tag, the build's FACTORY_BASE_IMAGE. */
  readonly baseImage: string;
}

/** How ensuring an image went. */
export type SandboxImageBuild =
  | { readonly ok: true; readonly image: string }
  | {
      readonly ok: false;
      /** The tag it was building. */
      readonly image: string;
      /** Why, in a line: docker's exit, the time limit, or Docker not running. */
      readonly error: string;
      /** The last lines of the build log (SANDBOX_BUILD_LOG_LINES at most). */
      readonly logTail: string;
      /** It ran past its time limit and was stopped. */
      readonly timedOut?: boolean;
    };

/** How many of a failed build log's last lines its Inbox item shows. */
export const SANDBOX_BUILD_LOG_LINES = 60;

/** A build gets this long before it is stopped and counts as failed. */
export const SANDBOX_BUILD_TIMEOUT_MS = 20 * 60_000;

/** The repository the Base image is tagged in: `software-factory-sandbox:<hash>`. */
export const BASE_IMAGE_REPOSITORY = "software-factory-sandbox";

/** Where a Target Repo keeps its toolchain's Dockerfile, read from its default branch only. */
export const SANDBOX_DOCKERFILE_PATH = ".sandcastle/Dockerfile";

/** The repository Repo images are tagged in: `sandcastle:<owner>-<name>-<hash>`. */
export const REPO_IMAGE_REPOSITORY = "sandcastle";

/**
 * A Target Repo's name as one Docker-tag-safe word, `<owner>-<name>` (lower
 * case, anything but letters, digits, `.`, `_` and `-` made `-`): the start
 * of its Repo image's tag and the name of its build log.
 */
export function repoImageSlug(targetRepo: string): string {
  const slug = targetRepo
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return (slug === "" ? "repo" : slug).slice(0, 100);
}

/** The first `FROM` of a short-form Dockerfile: the Base image, by its build arg, optionally named as a stage. */
const FROM_BASE_IMAGE = /^(?:\$\{FACTORY_BASE_IMAGE\}|\$FACTORY_BASE_IMAGE)(?:\s+[Aa][Ss]\s+\S+)?$/;

/**
 * Whether a `.sandcastle/Dockerfile` is in the short form (ADR-0018): its
 * first `FROM` is `${FACTORY_BASE_IMAGE}`, after `ARG FACTORY_BASE_IMAGE`,
 * with only comments, parser directives and other `ARG`s before it. Anything
 * else (the old full-template form's `FROM node:22-bookworm`, or no `FROM`)
 * is refused before any build.
 */
export function isShortFormDockerfile(dockerfile: string): boolean {
  let declared = false;
  for (const raw of dockerfile.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const [instruction = "", ...rest] = line.split(/\s+/);
    switch (instruction.toUpperCase()) {
      case "ARG":
        if (rest.some((name) => name === "FACTORY_BASE_IMAGE" || name.startsWith("FACTORY_BASE_IMAGE="))) declared = true;
        continue;
      case "FROM":
        return declared && FROM_BASE_IMAGE.test(rest.join(" "));
      default:
        return false;
    }
  }
  return false;
}

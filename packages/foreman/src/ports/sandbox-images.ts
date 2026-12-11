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

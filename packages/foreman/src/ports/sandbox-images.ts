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
   * is `sandcastle:<owner>-<name>-<hash>`: the hash of what is built (the
   * Dockerfile with the factory's last stage added), the Base image's id, the
   * agent's uid and gid, and a Rebuild's `revision`, so a changed Dockerfile,
   * a new Base image, a factory update that changes the last stage or the
   * agent user, or a Rebuild, is a new tag. The factory's last stage is added
   * after the repo's own steps (setuid bits stripped, the hook, settings and
   * commands checked, `USER agent`), and a Dockerfile not in the short form is
   * refused without building. The last build's log is kept per repo. Never
   * rejects for a failed build.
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
  /** Removes an image the factory built, through the same queue: Onboarding's proof once it is checked. Never rejects; what couldn't be removed is only logged. */
  removeImage(image: string): Promise<void>;
}

/** How a Repo image build goes. */
export interface RepoImageBuildOptions {
  /**
   * Build it without Docker's layer cache, even when its tag exists, as the
   * Target Repo page's Rebuild asks. A Rebuild also gives the request a new
   * `revision`, so it is a new tag and the image Runs still use stays.
   */
  readonly rebuild?: boolean;
  /**
   * Onboarding's proof of a branch's Dockerfile, before its PR: tagged
   * `sandcastle-onboarding:<owner>-<name>-<hash>` with its log at
   * `onboarding/<owner>-<name>.log`, so the repo's own tag, its log and its
   * clean-up are never touched. The Foreman removes it after the check.
   */
  readonly onboarding?: boolean;
}

/** Which images to clean up: the Base image's, or a repo's, all but the ones kept. */
export interface PruneImagesRequest {
  /** The repo whose Repo images go; undefined for the Base image's. */
  readonly targetRepo?: string;
  /** The tags that stay: the current and the previous one. */
  readonly keep: readonly string[];
  /**
   * The images a Run working or waiting on the owner, or a test run, still
   * uses, which stay too: a waiting Run has no container holding its image,
   * and its next turn starts in it.
   */
  readonly inUse?: readonly string[];
}

/** A Target Repo's image to find or build: its `.sandcastle/Dockerfile`, read from its default branch, on the Base image. */
export interface RepoImageRequest {
  readonly targetRepo: string;
  /** The text of `.sandcastle/Dockerfile` on the repo's default branch. */
  readonly dockerfile: string;
  /** The Base image's tag, the build's FACTORY_BASE_IMAGE. */
  readonly baseImage: string;
  /** A Rebuild's mark (when it was asked), part of the tag's hash, so the rebuilt image is a new tag. None until the repo is rebuilt. */
  readonly revision?: string;
  /**
   * The Run Recipe's Warm step, read from the default branch, when it has one
   * (spec #175, change 6): its script, and the files its Warm inputs list
   * (a folder as every file in it), with their contents. Part of the tag's
   * hash, so an input's change is a new tag; none leaves the tag as it was.
   */
  readonly warm?: RepoImageWarm;
}

/** A Repo image's Warm step: the script run as its last repo layer, and the only repo files copied in for it. */
export interface RepoImageWarm {
  readonly script: string;
  /** Repo-relative file paths with their text, sorted by path. */
  readonly inputs: readonly { readonly path: string; readonly content: string }[];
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
      /** It never ran: docker couldn't be run or reached, or the Base image to build on wasn't there. Not the Dockerfile's doing. */
      readonly notStarted?: true;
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

/** The repository Onboarding's proof images are tagged in, apart from the repos' own: `sandcastle-onboarding:<owner>-<name>-<hash>`. */
export const ONBOARDING_IMAGE_REPOSITORY = "sandcastle-onboarding";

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

/** A comment BuildKit could read as a parser directive (`# syntax=…`, `# escape=…`, `# check=…`): `# key=value`. */
const PARSER_DIRECTIVE = /^#\s*[A-Za-z][A-Za-z0-9]*\s*=/;

/** A line Docker continues onto the next one: it ends in `\` (the default escape), perhaps with blanks after it. */
const CONTINUED = /\\[ \t]*$/;

/**
 * The Dockerfile's instructions, each continued line joined onto the one it
 * continues, as Docker reads them (comments and blank lines dropped, also
 * inside a continuation); and the comments that came before the first one.
 */
function instructions(dockerfile: string): { readonly leadingComments: readonly string[]; readonly lines: readonly string[] } {
  const leadingComments: string[] = [];
  const lines: string[] = [];
  let current: string | undefined;
  for (const raw of dockerfile.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#")) {
      if (current === undefined && lines.length === 0) leadingComments.push(line);
      continue;
    }
    if (line === "") continue;
    const text = line.replace(CONTINUED, "");
    current = current === undefined ? text : `${current}${text}`;
    if (CONTINUED.test(line)) continue;
    lines.push(current);
    current = undefined;
  }
  if (current !== undefined) lines.push(current);
  return { leadingComments, lines };
}

/** Whether a line starts a FROM instruction. */
const isFrom = (line: string) => /^from(?:\s|$)/i.test(line.trim());

/**
 * Why a `.sandcastle/Dockerfile` isn't in the short form (ADR-0018), as a
 * clause ("its first FROM isn't …"), or undefined when it is. The short form
 * is one stage: its only `FROM` is `${FACTORY_BASE_IMAGE}`, after
 * `ARG FACTORY_BASE_IMAGE`, with only comments and other `ARG`s before it,
 * and no parser directive. The factory puts its own `# syntax=` line first in
 * what it builds; a repo's directive could choose another BuildKit frontend,
 * which could leave the factory's last stage out, and a second stage could
 * copy the Base image's hook and settings into an image of its own. The old
 * full-template form (its own `FROM node:22-bookworm`) is refused the same
 * way. Every refusal says this, in these words: the docker adapter's error,
 * Onboarding's check and the needs-converting item.
 */
export function shortFormProblem(dockerfile: string): string | undefined {
  const { leadingComments, lines } = instructions(dockerfile);
  const notFirst = "its first FROM isn't ${FACTORY_BASE_IMAGE} after ARG FACTORY_BASE_IMAGE";
  let declared = false;
  let from = -1;
  for (const [index, line] of lines.entries()) {
    const [instruction = "", ...rest] = line.split(/\s+/);
    if (instruction.toUpperCase() === "FROM") {
      from = index;
      if (!declared || !FROM_BASE_IMAGE.test(rest.join(" "))) return notFirst;
      break;
    }
    if (instruction.toUpperCase() !== "ARG") return notFirst;
    if (rest.some((name) => name === "FACTORY_BASE_IMAGE" || name.startsWith("FACTORY_BASE_IMAGE="))) declared = true;
  }
  if (from === -1) return notFirst;
  const directive = leadingComments.find((comment) => PARSER_DIRECTIVE.test(comment));
  if (directive !== undefined) return `it has a parser directive (${directive}): the factory chooses how the file is read`;
  // Docker's reading of the lines, and, to be sure, every line as written: one FROM in each.
  const physical = dockerfile.split(/\r?\n/).filter(isFrom).length;
  if (lines.slice(from + 1).some(isFrom) || physical > 1) return "it has more than one FROM: the short form is one stage, on the base image";
  return undefined;
}

/** Whether a `.sandcastle/Dockerfile` is in the short form (`shortFormProblem` says why not). */
export function isShortFormDockerfile(dockerfile: string): boolean {
  return shortFormProblem(dockerfile) === undefined;
}

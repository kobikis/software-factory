import { createHash } from "node:crypto";
import type { CommandResult, RebuildSandboxImage, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import { isBaseImageBuildItem, type SandboxBuildFailedItem, type SandboxDockerfileOldFormItem } from "./inbox.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import type { RepoHost, RepoImageBuildOptions, RepoImageRequest, RepoImageWarm, SandboxImageBuild, SandboxImages } from "./ports/index.ts";
import { BASE_IMAGE_REPOSITORY, SANDBOX_BUILD_TIMEOUT_MS, SANDBOX_DOCKERFILE_PATH, shortFormProblem } from "./ports/sandbox-images.ts";
import { duration } from "./retries.ts";
import { warmStep } from "./run-recipe.ts";
import { errorText } from "./text.ts";

/** Where a repo's `.sandcastle/Dockerfile`, and its Run Recipe's Warm step and inputs, are read from: its default branch. */
type RepoFiles = Pick<RepoHost, "readFile" | "listFiles">;

/** Runs a read of `what` from the repo's default branch, saying which on failure. */
async function reading<T>(targetRepo: string, what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw new Error(`Couldn't read ${what} from ${targetRepo}'s default branch: ${errorText(error)}`, { cause: error });
  }
}

/**
 * The repo's Run Recipe's Warm step on its default branch, with its inputs'
 * files and their contents, and those contents by blob id, to pass as `known`
 * next time so an unchanged input isn't read again. Undefined without a Warm
 * step. Rejects when the recipe or an input can't be read, naming which.
 */
async function readWarm(
  repoHost: RepoFiles,
  targetRepo: string,
  known: ReadonlyMap<string, string> = new Map(),
): Promise<{ readonly warm: RepoImageWarm; readonly contents: Map<string, string> } | undefined> {
  const recipe = await reading(targetRepo, ONBOARDING_FILES.runRecipe, () => repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe));
  const step = recipe === undefined ? undefined : warmStep(recipe);
  if (step === undefined) return undefined;
  const files = step.inputs.length === 0 ? [] : await reading(targetRepo, "the Run Recipe's Warm inputs", () => repoHost.listFiles(targetRepo, step.inputs));
  const contents = new Map<string, string>();
  const inputs: { path: string; content: string }[] = [];
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const content = known.get(file.blob) ?? (await reading(targetRepo, file.path, () => repoHost.readFile(targetRepo, file.path)));
    if (content === undefined) throw new Error(`Couldn't read ${file.path} from ${targetRepo}'s default branch: it is listed but has no content`);
    contents.set(file.blob, content);
    inputs.push({ path: file.path, content });
  }
  return { warm: { script: step.script, inputs }, contents };
}

/**
 * The repo's `.sandcastle/Dockerfile` on its default branch; undefined when
 * it has none, so its Runs use the Base image.
 */
async function readRepoDockerfile(repoHost: RepoFiles, targetRepo: string): Promise<string | undefined> {
  const dockerfile = await reading(targetRepo, SANDBOX_DOCKERFILE_PATH, () => repoHost.readFile(targetRepo, SANDBOX_DOCKERFILE_PATH));
  return dockerfile === undefined || dockerfile.trim() === "" ? undefined : dockerfile;
}

/**
 * The Repo image a Foreman would have built for the repo as its default branch
 * is now, for a test run without a Foreman. Undefined when its Runs use the
 * Base image. Rejects when a file can't be read, naming which.
 */
export async function repoImageRequest(repoHost: RepoFiles, targetRepo: string, baseImage: string): Promise<RepoImageRequest | undefined> {
  const dockerfile = await readRepoDockerfile(repoHost, targetRepo);
  if (dockerfile === undefined) return undefined;
  const read = await readWarm(repoHost, targetRepo);
  return { targetRepo, dockerfile, baseImage, ...(read !== undefined && { warm: read.warm }) };
}

/** What the sandbox images need from the Foreman that hosts them. */
export interface SandboxImagesHost extends Pick<ForemanContext, "serially" | "openInboxItem" | "closeInboxItem" | "inbox" | "emit" | "now"> {
  /** Runs `task` after `delayMs`, in turn with the Foreman's commands and Run events. */
  later(delayMs: number, task: () => Promise<void>): void;
  readonly images: SandboxImages;
  /** Where each repo's files are read from: its default branch (a Local repo's, the owner's folder's). */
  readonly repoHost: RepoFiles;
  /** FACTORY_SANDBOX_IMAGE: when set, every Run uses it and the factory builds nothing. */
  readonly override?: string;
  /** New Runs may start again: start the Runs that waited, and dispatch every Frontier. */
  resume(): Promise<void>;
  /**
   * The images a Run working or waiting on the owner, or the local tests,
   * still use: cleaning up old images leaves them, as a waiting Run's next
   * turn and its finish check start in its image.
   */
  imagesInUse(): readonly string[];
}

/** Why a Run waits while the Base image builds, as an Order's conversation says it. */
export const BASE_IMAGE_BUILDING =
  "The factory is building its sandbox base image, so the Order's next Run waits until it's built (a first build takes a few minutes).";

/** Why a Run waits while the Base image's build has failed, as an Order's conversation says it. */
export const BASE_IMAGE_FAILED = "The sandbox base image failed to build, so the Order's next Run waits until you retry it from the Inbox.";

/** Why a Run waits while its repo's image builds, as an Order's conversation says it. */
export function repoImageBuilding(targetRepo: string): string {
  return `The factory is building ${targetRepo}'s Repo image from its ${SANDBOX_DOCKERFILE_PATH}, so the Order's next Run waits until it's built.`;
}

/** Why a Run waits while its repo's image build has failed, as an Order's conversation says it. */
export function repoImageFailed(targetRepo: string): string {
  return `${targetRepo}'s Repo image failed to build, so the Order's next Run waits until you retry it or use the base image from the Inbox.`;
}

/** Why a Run waits while its repo's Dockerfile isn't in the short form (the old full-template form, say), as an Order's conversation says it. */
export function repoDockerfileOldForm(targetRepo: string): string {
  return `${targetRepo}'s ${SANDBOX_DOCKERFILE_PATH} isn't in the short form, so the Order's next Run waits until you convert it or use the base image from the Inbox.`;
}

/** How often a repo's `.sandcastle/Dockerfile` that couldn't be read, with no earlier image to fall back on, is read again. */
export const UNREADABLE_DOCKERFILE_RETRY_MS = 60_000;

/** Why a Run waits while its repo's Dockerfile can't be read and it has no earlier image, as an Order's conversation says it. */
export function repoDockerfileUnreadable(reason: string): string {
  return `${/[.!?]$/.test(reason) ? reason : `${reason}.`} The Order's next Run waits; the factory reads it again every minute.`;
}

/** A repo the owner chose to run on the Base image while its Dockerfile is the one that failed (by hash). */
export interface SandboxImageOverride {
  readonly targetRepo: string;
  readonly dockerfileHash: string;
}

/** A Rebuild of a repo's image: the Dockerfile it rebuilt (by hash), and its revision, which the Repo image's tag hashes. */
export interface SandboxImageRebuild {
  readonly targetRepo: string;
  readonly dockerfileHash: string;
  readonly revision: string;
}

/** An image's current tag (the latest the factory built or found), the one before it, and when the current one was built, if the factory built it. */
export interface SandboxImageRecord {
  readonly current: string;
  readonly previous?: string;
  readonly builtAt?: string;
}

/**
 * The sandbox images' part of the factory's checkpoint: the owner's Use the
 * base image choices, and the Base image's and each repo's current and
 * previous tags, the two kept when older ones are removed. Build items are in the Inbox.
 */
export interface SandboxImagesState {
  readonly overrides: readonly SandboxImageOverride[];
  /** Missing from a checkpoint saved before images were kept. */
  readonly base?: SandboxImageRecord;
  readonly repos?: readonly (SandboxImageRecord & { readonly targetRepo: string })[];
  /** Each repo's last Rebuild, for as long as its Dockerfile is the one rebuilt, so its rebuilt image is found again after a restart. */
  readonly rebuilds?: readonly SandboxImageRebuild[];
}

/**
 * A Target Repo's sandbox image as its page shows it: the Foreman's own
 * word for the repo's image (`RepoImageState`; `building` and `failed` also
 * while the Base image, which every repo waits for, builds or failed), or
 * - `unchecked`: not looked at since the factory started (it is before the repo's next Run);
 * - `forced`: FACTORY_SANDBOX_IMAGE names the image every Run uses.
 */
export interface SandboxImageView {
  readonly targetRepo: string;
  readonly state: RepoImageState | "unchecked" | "forced";
  /** The image's tag: the one its Runs start in, or, while building or failed, the last one it had. */
  readonly image?: string;
  /** When that image was built, when the factory built it. */
  readonly builtAt?: string;
  /** Whose last build log there is to read: the repo's or the Base image's. */
  readonly log?: "repo" | "base";
  /** Whether Rebuild may be asked now. */
  readonly canRebuild: boolean;
  /** What the state means, in a sentence. */
  readonly summary: string;
}

/** The Target Repo page's words for each state. */
export const SANDBOX_IMAGE_SUMMARIES = {
  own: `Its Runs use its Repo image, built from its ${SANDBOX_DOCKERFILE_PATH} on the base image.`,
  base: `It has no ${SANDBOX_DOCKERFILE_PATH} on its default branch, so its Runs use the base image.`,
  override: `You chose Use the base image for its current ${SANDBOX_DOCKERFILE_PATH}, so its Runs use the base image until the file changes. Rebuild tries its Repo image again.`,
  building: `Its Repo image is building from its ${SANDBOX_DOCKERFILE_PATH}. Its Runs wait until it's built.`,
  failed: "Its Repo image failed to build. Its Runs wait until you rebuild it, or retry or use the base image from the Inbox.",
  oldForm: `Its ${SANDBOX_DOCKERFILE_PATH} isn't in the short form, so the factory won't build it. Its Runs wait until you convert it to the short form and rebuild, or use the base image from the Inbox.`,
  baseBuilding: "The factory is building its sandbox base image. Every Run waits until it's built.",
  baseFailed: "The sandbox base image failed to build. Every Run waits until you retry it from the Inbox.",
  unchecked: `Not looked at since the factory started: its ${SANDBOX_DOCKERFILE_PATH} is read before its next Run.`,
} as const;

/**
 * Where a repo's image is, as last looked at just before one of its Runs.
 * Its `state` is the one word for it that the Target Repo page shows too
 * (`RepoImageState`).
 */
type RepoState =
  /** No `.sandcastle/Dockerfile` on its default branch (or an empty one): it runs on the Base image. */
  | { readonly state: "base" }
  /** The owner chose Use the base image for this Dockerfile. */
  | { readonly state: "override" }
  /** Its image for `key` (the Dockerfile's hash, the Base image and a Rebuild's revision) is being looked for or built. */
  | { readonly state: "building"; readonly key: string }
  /** Its own Repo image, built (or found) for `key`. */
  | { readonly state: "own"; readonly key: string; readonly image: string }
  /** Its build failed: its item is open, and its Runs wait. */
  | { readonly state: "failed" }
  /** Its Dockerfile is in the old full-template form: its item is open, and its Runs wait. */
  | { readonly state: "oldForm" }
  /** Its Dockerfile couldn't be read and it had no image before: its Runs wait, and it is read again every minute. */
  | { readonly state: "unreadable"; readonly reason: string };

/** A repo's image state: the Foreman's word for it, which its Target Repo page shows too. */
export type RepoImageState = RepoState["state"];

/** A Dockerfile's hash, the key a Use the base image choice ends with. */
export function dockerfileHash(dockerfile: string): string {
  return createHash("sha256").update(dockerfile).digest("hex").slice(0, 16);
}

/**
 * Which sandbox image each Run starts in (ADR-0018).
 *
 * The Base image is ensured when the Foreman starts (reused when its hash has
 * an image, built otherwise), and every new Run waits, factory-wide, until it
 * exists. A failed or timed-out build opens one SandboxBuildFailed item with
 * Retry only; while it is open every Run still waits, no attempt is counted,
 * and a restart keeps it (and builds nothing until Retry).
 *
 * Each Target Repo runs in its own image when its default branch has a
 * `.sandcastle/Dockerfile`: just before each of its Runs (`prepare`) the file
 * is read there, never from a Ticket's branch, and the Repo image for it and
 * the Base image is used, or built in the background while the repo's Runs
 * wait. A repo without one runs on the Base image. A failed repo build opens
 * one item for the repo, with Retry and Use the base image; the latter runs
 * the repo on the Base image until its Dockerfile changes. A Dockerfile not
 * in the short form (the old full-template form) is refused before any
 * build: one SandboxDockerfileOldForm item for the repo, with Check again and
 * the same Use the base image, and its Runs wait. Runs that are already
 * working keep the image they started in.
 *
 * FACTORY_SANDBOX_IMAGE (`override`) wins for every Run and nothing is built.
 */
export function createSandboxImages(host: SandboxImagesHost) {
  /** Where the Base image is: being looked for or built, built (its tag), or failed (its item is open). */
  let base: { readonly state: "building" } | { readonly state: "ready"; readonly image: string } | { readonly state: "failed" } = { state: "building" };
  /** Each repo's state; every change tells the Surfaces, so its page follows it. */
  const repos = new RepoStates((targetRepo) => changed(targetRepo));
  /** The Base image's and each repo's current and previous tags. */
  let baseRecord: SandboxImageRecord | undefined;
  const records = new Map<string, SandboxImageRecord>();
  /** Use the base image, by repo: the hash of the Dockerfile that failed. */
  const overrides = new Map<string, string>();
  /** Each repo's last Rebuild: the hash of the Dockerfile rebuilt, and the revision its tag hashes. */
  const rebuilds = new Map<string, { readonly dockerfileHash: string; readonly revision: string }>();
  /** The repos whose Dockerfile is to be read again, having failed to be read. */
  const rereads = new Set<string>();
  /** Work waiting for a repo's image (the local tests), run once the repo may start Runs again. */
  const waiters = new Map<string, (() => Promise<void>)[]>();
  /** Builds in flight (the Base image's and repos'), so a drain waits for them. Never checkpointed. */
  const inFlight = new Set<number>();
  let builds = 0;
  /** Each repo's Warm inputs' contents as last read, by blob id, so an unchanged input isn't read again before every Run. */
  const warmContents = new Map<string, Map<string, string>>();

  function buildItems(): SandboxBuildFailedItem[] {
    return host.inbox().filter((item): item is SandboxBuildFailedItem => item.kind === "SandboxBuildFailed");
  }

  function baseItem(): SandboxBuildFailedItem | undefined {
    return buildItems().find(isBaseImageBuildItem);
  }

  function oldFormItems(): SandboxDockerfileOldFormItem[] {
    return host.inbox().filter((item): item is SandboxDockerfileOldFormItem => item.kind === "SandboxDockerfileOldForm");
  }

  /** The repo's open item, if any: its failed build, or its Dockerfile in the old form. */
  function repoItem(targetRepo: string): SandboxBuildFailedItem | SandboxDockerfileOldFormItem | undefined {
    return buildItems().find((item) => item.targetRepo === targetRepo) ?? oldFormItems().find((item) => item.targetRepo === targetRepo);
  }

  /** Tells the Surfaces a repo's image (or, without one, the Base image, so every repo's) may look different now. */
  function changed(targetRepo?: string): void {
    host.emit({ type: "SandboxImageChanged", at: host.now(), ...(targetRepo !== undefined && { targetRepo }) }).catch((error: unknown) => {
      console.error("Foreman could not tell the Surfaces a sandbox image changed", error);
    });
  }

  /**
   * Keeps `image` as the current one of the repo's (or the Base image's)
   * images, the one before it as the previous, and when it was built if
   * `built`. After a build, every older image of it is removed.
   */
  function remember(targetRepo: string | undefined, image: string, built: boolean): void {
    const known = targetRepo === undefined ? baseRecord : records.get(targetRepo);
    const builtAt = built ? host.now() : known?.current === image ? known.builtAt : undefined;
    const previous = known === undefined || known.current === image ? known?.previous : known.current;
    const record: SandboxImageRecord = { current: image, ...(previous !== undefined && { previous }), ...(builtAt !== undefined && { builtAt }) };
    if (targetRepo === undefined) baseRecord = record;
    else records.set(targetRepo, record);
    if (!built) return;
    const keep = previous === undefined ? [image] : [image, previous];
    const inUse = [...new Set(host.imagesInUse())].filter((used) => !keep.includes(used));
    host.images
      .pruneImages({ ...(targetRepo !== undefined && { targetRepo }), keep, ...(inUse.length > 0 && { inUse }) })
      .catch((error: unknown) => console.error(`Foreman could not clean up ${targetRepo ?? "the base"}'s old sandbox images`, error));
  }

  /** Builds the Base image in the background; its outcome is handled in turn with the Foreman's commands and Run events. */
  function build(): void {
    base = { state: "building" };
    changed();
    const build = ++builds;
    inFlight.add(build);
    void host.images
      .ensureBase()
      .catch((error: unknown): SandboxImageBuild => ({ ok: false, image: BASE_IMAGE_REPOSITORY, error: errorText(error), logTail: "" }))
      .then((result) =>
        host.serially(() => {
          inFlight.delete(build);
          return built(result);
        }),
      )
      .catch((error: unknown) => console.error("Foreman could not take the sandbox base image's build", error));
  }

  /**
   * Opens the one SandboxBuildFailed item for a failed build of the Base
   * image or, with `repo`, of that repo's Repo image (unless one is open).
   */
  async function openBuildFailed(result: Extract<SandboxImageBuild, { ok: false }>, repo?: { readonly targetRepo: string; readonly dockerfileHash: string }): Promise<void> {
    const what = repo === undefined ? "The sandbox base image" : `${repo.targetRepo}'s Repo image`;
    console.error(`${what} ${result.image} failed to build: ${result.error}`);
    if ((repo === undefined ? baseItem() : repoItem(repo.targetRepo)) !== undefined) return;
    const how = result.timedOut ? `didn't build within ${duration(SANDBOX_BUILD_TIMEOUT_MS)}` : "failed to build";
    const waits = repo === undefined ? "Every Run waits until you retry." : "Its Runs wait until you retry or use the base image.";
    await host.openInboxItem({
      kind: "SandboxBuildFailed",
      title: `${what} ${how}. ${waits}`,
      ...repo,
      image: result.image,
      error: result.error,
      logTail: result.logTail,
      ...(result.timedOut && { timedOut: true }),
    });
  }

  async function built(result: SandboxImageBuild): Promise<void> {
    if (result.ok) {
      remember(undefined, result.image, true);
      base = { state: "ready", image: result.image };
      changed();
      await ready();
      return;
    }
    base = { state: "failed" };
    changed();
    await openBuildFailed(result);
  }

  /** What a repo's image is known by in its state: its Dockerfile, the Base image, a Rebuild's revision, and its Warm step. */
  function keyOf(request: RepoImageRequest): string {
    const warm = request.warm === undefined ? [] : [createHash("sha256").update(JSON.stringify(request.warm)).digest("hex").slice(0, 16)];
    return [dockerfileHash(request.dockerfile), request.baseImage, request.revision ?? "", ...warm].join(" ");
  }

  /** The repo's Warm step (`readWarm`), with an input read again only when its blob changed. */
  async function warmOf(targetRepo: string): Promise<RepoImageWarm | undefined> {
    const read = await readWarm(host.repoHost, targetRepo, warmContents.get(targetRepo));
    if (read === undefined) warmContents.delete(targetRepo);
    else warmContents.set(targetRepo, read.contents);
    return read?.warm;
  }

  /** Builds the repo's image in the background, through the image builder's queue; its Runs wait meanwhile. */
  function buildRepo(request: RepoImageRequest, options: RepoImageBuildOptions = {}): void {
    const { targetRepo } = request;
    const key = keyOf(request);
    repos.set(targetRepo, { state: "building", key });
    const build = ++builds;
    inFlight.add(build);
    void host.images
      .ensureRepo(request, ...(options.rebuild ? [{ rebuild: true }] : []))
      .catch((error: unknown): SandboxImageBuild => ({ ok: false, image: targetRepo, error: errorText(error), logTail: "" }))
      .then((result) =>
        host.serially(() => {
          inFlight.delete(build);
          return repoBuilt(targetRepo, dockerfileHash(request.dockerfile), key, result);
        }),
      )
      .catch((error: unknown) => console.error(`Foreman could not take ${targetRepo}'s Repo image build`, error));
  }

  async function repoBuilt(targetRepo: string, hash: string, key: string, result: SandboxImageBuild): Promise<void> {
    const current = repos.get(targetRepo);
    // A newer look at the repo started another build, whose outcome counts instead.
    if (current?.state !== "building" || current.key !== key) return;
    if (result.ok) {
      remember(targetRepo, result.image, true);
      repos.set(targetRepo, { state: "own", key, image: result.image });
      await ready(targetRepo);
      return;
    }
    repos.set(targetRepo, { state: "failed" });
    await openBuildFailed(result, { targetRepo, dockerfileHash: hash });
  }

  /** New Runs may start again (on one repo, or, without one, anywhere): the work that waited for an image goes, then the held Runs. */
  async function ready(targetRepo?: string): Promise<void> {
    for (const [repo, tasks] of [...waiters]) {
      if (targetRepo !== undefined && repo !== targetRepo) continue;
      if (newRunsWait(repo) !== undefined) continue;
      waiters.delete(repo);
      for (const task of tasks) {
        try {
          await task();
        } catch (error) {
          console.error(`Foreman could not take up what waited for ${repo}'s Repo image`, error);
        }
      }
    }
    await host.resume();
  }

  /**
   * Looks at the repo's `.sandcastle/Dockerfile` on its default branch, just
   * before one of its Runs, and makes sure its image is there: the Base image
   * when it has none or the owner chose it, its Repo image when built, else
   * a build in the background (the repo's Runs wait). Never throws.
   */
  async function prepare(targetRepo: string, options: { readonly rebuild?: boolean } = {}): Promise<void> {
    if (host.override !== undefined || base.state !== "ready") return;
    const baseImage = base.image;
    const open = repoItem(targetRepo);
    if (open !== undefined) {
      repos.set(targetRepo, { state: open.kind === "SandboxDockerfileOldForm" ? "oldForm" : "failed" });
      return;
    }
    let dockerfile: string | undefined;
    let warm: RepoImageWarm | undefined;
    try {
      dockerfile = await readRepoDockerfile(host.repoHost, targetRepo);
      // The Run Recipe's Warm step is built into the repo's own image, so only a repo with a Dockerfile has one.
      if (dockerfile !== undefined) warm = await warmOf(targetRepo);
    } catch (error) {
      const reason = errorText(error);
      // The host blinked: the image the repo's last Run was given still stands, or the one the checkpoint remembers.
      const known = repos.get(targetRepo);
      const remembered = records.get(targetRepo)?.current;
      if (known?.state === "base" || known?.state === "override" || known?.state === "own") console.error(`${reason}; its Runs keep the image they had`);
      else if (known === undefined && remembered !== undefined) {
        console.error(`${reason}; its Runs use the image it had before the factory restarted, ${remembered}`);
        repos.set(targetRepo, { state: "own", key: "", image: remembered });
      } else unreadable(targetRepo, reason);
      return;
    }
    if (dockerfile === undefined) {
      overrides.delete(targetRepo);
      repos.set(targetRepo, { state: "base" });
      return;
    }
    const hash = dockerfileHash(dockerfile);
    // A Rebuild's revision lasts as long as the Dockerfile it rebuilt; Rebuild makes a new one.
    if (options.rebuild) rebuilds.set(targetRepo, { dockerfileHash: hash, revision: host.now() });
    else if (rebuilds.get(targetRepo)?.dockerfileHash !== hash) rebuilds.delete(targetRepo);
    const chosen = overrides.get(targetRepo);
    if (chosen === hash) {
      repos.set(targetRepo, { state: "override" });
      return;
    }
    // The Dockerfile changed on the default branch: Use the base image ended by itself.
    if (chosen !== undefined) overrides.delete(targetRepo);
    const problem = shortFormProblem(dockerfile);
    if (problem !== undefined) {
      await refuseOldForm(targetRepo, hash, problem);
      return;
    }
    const revision = rebuilds.get(targetRepo)?.revision;
    const request: RepoImageRequest = { targetRepo, dockerfile, baseImage, ...(revision !== undefined && { revision }), ...(warm !== undefined && { warm }) };
    const key = keyOf(request);
    const current = repos.get(targetRepo);
    if ((current?.state === "own" || current?.state === "building") && current.key === key) return;
    let found: string | undefined;
    try {
      if (!options.rebuild) found = await host.images.builtRepo(request);
    } catch (error) {
      console.error(`Foreman could not look for ${targetRepo}'s Repo image; it builds it`, error);
    }
    if (found !== undefined) {
      remember(targetRepo, found, false);
      repos.set(targetRepo, { state: "own", key, image: found });
    } else buildRepo(request, options);
  }

  /** The repo's Dockerfile couldn't be read and it has no image to fall back on: its Runs wait, and it is read again every minute. */
  function unreadable(targetRepo: string, reason: string): void {
    repos.set(targetRepo, { state: "unreadable", reason });
    if (rereads.has(targetRepo)) return;
    rereads.add(targetRepo);
    host.later(UNREADABLE_DOCKERFILE_RETRY_MS, async () => {
      rereads.delete(targetRepo);
      if (repos.get(targetRepo)?.state !== "unreadable") return;
      repos.delete(targetRepo);
      await prepare(targetRepo);
      if (newRunsWait(targetRepo) === undefined) await ready(targetRepo);
    });
  }

  /** The repo's Dockerfile isn't in the short form (`problem` says why): refused before any build, with one item for the repo, and its Runs wait. */
  async function refuseOldForm(targetRepo: string, hash: string, problem: string): Promise<void> {
    repos.set(targetRepo, { state: "oldForm" });
    console.error(`${targetRepo}'s ${SANDBOX_DOCKERFILE_PATH} isn't in the short form (${problem}); the factory won't build it`);
    await host.openInboxItem({
      kind: "SandboxDockerfileOldForm",
      title: `${targetRepo}'s ${SANDBOX_DOCKERFILE_PATH} needs converting to the short form. Its Runs wait until you convert it or use the base image.`,
      targetRepo,
      dockerfileHash: hash,
      problem,
    });
  }

  /** Why no new Run may start (anywhere, or on `targetRepo`) for want of an image, or undefined when they may. */
  function newRunsWait(targetRepo?: string): string | undefined {
    if (host.override !== undefined) return undefined;
    if (base.state !== "ready") return base.state === "failed" ? BASE_IMAGE_FAILED : BASE_IMAGE_BUILDING;
    if (targetRepo === undefined) return undefined;
    const repo = repos.get(targetRepo);
    if (repo?.state === "building") return repoImageBuilding(targetRepo);
    if (repo?.state === "failed") return repoImageFailed(targetRepo);
    if (repo?.state === "oldForm") return repoDockerfileOldForm(targetRepo);
    if (repo?.state === "unreadable") return repoDockerfileUnreadable(repo.reason);
    return undefined;
  }

  /** The image a new Run (or test run) on `targetRepo` starts in, as last prepared, or undefined while there is none to start in. */
  function imageFor(targetRepo: string): string | undefined {
    if (host.override !== undefined) return host.override;
    if (base.state !== "ready") return undefined;
    const repo = repos.get(targetRepo);
    if (repo === undefined || repo.state === "base" || repo.state === "override") return base.image;
    return repo.state === "own" ? repo.image : undefined;
  }

  /** The repo's sandbox image as its Target Repo page shows it. */
  async function view(targetRepo: string): Promise<SandboxImageView> {
    if (host.override !== undefined) {
      return { targetRepo, state: "forced", image: host.override, canRebuild: false, summary: `FACTORY_SANDBOX_IMAGE is set, so every Run uses ${host.override} and the factory builds no image.` };
    }
    const repoLog = (await logOf(targetRepo)) ? ({ log: "repo" } as const) : {};
    const baseLog = (await logOf(undefined)) ? ({ log: "base" } as const) : {};
    const record = records.get(targetRepo);
    const shown = (image: string | undefined, from: SandboxImageRecord | undefined) => ({
      ...(image !== undefined && { image }),
      ...(image !== undefined && from?.current === image && from.builtAt !== undefined && { builtAt: from.builtAt }),
    });
    if (base.state !== "ready") {
      const failed = base.state === "failed";
      return {
        targetRepo,
        state: failed ? "failed" : "building",
        ...shown(baseRecord?.current, baseRecord),
        ...baseLog,
        canRebuild: false,
        summary: failed ? SANDBOX_IMAGE_SUMMARIES.baseFailed : SANDBOX_IMAGE_SUMMARIES.baseBuilding,
      };
    }
    const repo = repos.get(targetRepo);
    switch (repo?.state) {
      case "own":
        return { targetRepo, state: "own", ...shown(repo.image, record), ...repoLog, canRebuild: true, summary: SANDBOX_IMAGE_SUMMARIES.own };
      case "base":
        return { targetRepo, state: "base", ...shown(base.image, baseRecord), ...baseLog, canRebuild: false, summary: SANDBOX_IMAGE_SUMMARIES.base };
      case "override":
        return { targetRepo, state: "override", ...shown(base.image, baseRecord), ...repoLog, canRebuild: true, summary: SANDBOX_IMAGE_SUMMARIES.override };
      case "building":
        return { targetRepo, state: "building", ...shown(record?.current, record), ...repoLog, canRebuild: false, summary: SANDBOX_IMAGE_SUMMARIES.building };
      case "failed":
        return { targetRepo, state: "failed", ...shown(record?.current, record), ...repoLog, canRebuild: true, summary: SANDBOX_IMAGE_SUMMARIES.failed };
      case "oldForm":
        return { targetRepo, state: "oldForm", ...shown(record?.current, record), ...repoLog, canRebuild: true, summary: SANDBOX_IMAGE_SUMMARIES.oldForm };
      case "unreadable":
        return { targetRepo, state: "unreadable", ...shown(record?.current, record), ...repoLog, canRebuild: true, summary: repoDockerfileUnreadable(repo.reason) };
      default:
        return { targetRepo, state: "unchecked", ...shown(record?.current, record), ...repoLog, canRebuild: true, summary: SANDBOX_IMAGE_SUMMARIES.unchecked };
    }
  }

  /** Whether a last build log is kept for the repo's image (or the Base image's). */
  async function logOf(targetRepo: string | undefined): Promise<boolean> {
    try {
      return (await host.images.buildLog(targetRepo)) !== undefined;
    } catch {
      return false;
    }
  }

  /**
   * Rebuild, from the repo's Target Repo page: its Dockerfile is read afresh
   * from its default branch and its image built again now, through the build
   * queue, without the layer cache. An open build item for it is closed, and
   * Use the base image ends: a build that fails opens a new item.
   */
  async function rebuild(command: RebuildSandboxImage): Promise<CommandResult<RebuildSandboxImage>> {
    const { targetRepo } = command;
    if (host.override !== undefined) return { ok: false, error: `FACTORY_SANDBOX_IMAGE is set, so every Run uses ${host.override} and the factory builds no image.` };
    if (base.state === "failed") return { ok: false, error: "The sandbox base image failed to build: retry it from the Inbox first." };
    if (base.state !== "ready") return { ok: false, error: "The sandbox base image is still building: every repo's image waits for it." };
    if (repos.get(targetRepo)?.state === "building") return { ok: false, error: `${targetRepo}'s Repo image is already building.` };
    const item = repoItem(targetRepo);
    const stillRefused = item?.kind === "SandboxDockerfileOldForm" ? await stillOldForm(targetRepo) : undefined;
    if (stillRefused !== undefined) return { ok: false, error: `${targetRepo}'s ${SANDBOX_DOCKERFILE_PATH} still isn't in the short form (${stillRefused}): convert it first.` };
    if (item !== undefined) await host.closeInboxItem(item, { outcome: "Approved", from: command.from, comment: "Rebuilt from the Target Repo page." });
    overrides.delete(targetRepo);
    repos.delete(targetRepo);
    await prepare(targetRepo, { rebuild: true });
    // Whatever the fresh look found, even nothing to build, the page reads it again.
    changed(targetRepo);
    const now = repos.get(targetRepo);
    if (newRunsWait(targetRepo) === undefined) await ready(targetRepo);
    if (now?.state === "base") return { ok: false, error: `${targetRepo} has no ${SANDBOX_DOCKERFILE_PATH} on its default branch, so its Runs use the base image: it has no image of its own to build.` };
    if (now?.state === "unreadable") return { ok: false, error: now.reason };
    return { ok: true };
  }

  /** Why the repo's Dockerfile on its default branch still isn't in the short form, or undefined when it is (or can't be read: the fresh look says why). */
  async function stillOldForm(targetRepo: string): Promise<string | undefined> {
    try {
      const dockerfile = await host.repoHost.readFile(targetRepo, SANDBOX_DOCKERFILE_PATH);
      return dockerfile === undefined || dockerfile.trim() === "" ? undefined : shortFormProblem(dockerfile);
    } catch {
      return undefined;
    }
  }

  /** Why a Run of `targetRepo` has no image to start in, as the Run's failure says it. */
  function noImageReason(targetRepo: string): string {
    const repo = repos.get(targetRepo);
    if (repo?.state === "unreadable") return repo.reason;
    return newRunsWait(targetRepo) ?? "The Run has no sandbox image to start in.";
  }

  return {
    /** How many image builds are running now. */
    buildsInFlight(): number {
      return inFlight.size;
    },
    /**
     * At the Foreman's start (in recovery, before any Run starts): with
     * FACTORY_SANDBOX_IMAGE, that; with a failed build's item still open,
     * nothing until Retry; with the Base image built for the current
     * definition, that; otherwise it is built, and Runs wait.
     */
    async start(): Promise<void> {
      if (host.override !== undefined) {
        base = { state: "ready", image: host.override };
        for (const failed of [...buildItems(), ...oldFormItems()]) {
          await host.closeInboxItem(failed, { outcome: "Withdrawn", comment: `FACTORY_SANDBOX_IMAGE is set, so every Run uses ${host.override}.` });
        }
        return;
      }
      if (baseItem() !== undefined) {
        base = { state: "failed" };
        return;
      }
      let found: string | undefined;
      try {
        found = await host.images.builtBase();
      } catch (error) {
        console.error("Foreman could not look for the sandbox base image; it builds it", error);
      }
      if (found !== undefined) {
        remember(undefined, found, false);
        base = { state: "ready", image: found };
      } else build();
    },

    prepare,
    newRunsWait,
    imageFor,

    /**
     * What an Onboarding branch's Dockerfile is built on now: the Base image,
     * or FACTORY_SANDBOX_IMAGE, on which nothing is built. Undefined while
     * there is no Base image.
     */
    buildBase(): { readonly image: string; readonly override?: true } | undefined {
      if (host.override !== undefined) return { image: host.override, override: true };
      return base.state === "ready" ? { image: base.image } : undefined;
    },

    /**
     * The image a Run of `targetRepo` starts in now, looking at the repo
     * first if no Run of it was prepared yet; undefined while there is none.
     */
    async imageForRun(targetRepo: string): Promise<string | undefined> {
      if (!repos.has(targetRepo)) await prepare(targetRepo);
      return imageFor(targetRepo);
    },

    /** The image the repo's local tests run in, looked at just before: or why they wait for it, or why there is none. */
    async testImage(targetRepo: string): Promise<{ readonly image: string } | { readonly wait: string } | { readonly unavailable: string }> {
      await prepare(targetRepo);
      const wait = newRunsWait(targetRepo);
      if (wait !== undefined) return { wait };
      const image = imageFor(targetRepo);
      return image === undefined ? { unavailable: noImageReason(targetRepo) } : { image };
    },

    noImageReason,

    /** Runs `task` (in the Foreman's turn) once Runs of `targetRepo` may start again for want of no image. */
    whenReady(targetRepo: string, task: () => Promise<void>): void {
      waiters.set(targetRepo, [...(waiters.get(targetRepo) ?? []), task]);
    },

    /**
     * Retry builds the image again (the repo's, read afresh from its default
     * branch), and Check again on an old-form item reads the file afresh. On
     * a repo's item, the reject is Use the base image: its Runs run on the
     * Base image until its Dockerfile changes.
     */
    async resolve(item: SandboxBuildFailedItem | SandboxDockerfileOldFormItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      const { targetRepo } = item;
      if (targetRepo === undefined) {
        if (command.decision !== "approve") return { ok: false, error: "A failed sandbox image build can only be retried." };
        await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
        build();
        return { ok: true };
      }
      if (command.decision === "approve") {
        await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
        repos.delete(targetRepo);
        await prepare(targetRepo);
        if (newRunsWait(targetRepo) === undefined) await ready(targetRepo);
        return { ok: true };
      }
      if (item.dockerfileHash !== undefined) overrides.set(targetRepo, item.dockerfileHash);
      await host.closeInboxItem(item, { outcome: "Rejected", from: command.from });
      repos.set(targetRepo, { state: "override" });
      await ready(targetRepo);
      return { ok: true };
    },

    view,
    rebuild,

    snapshot(): SandboxImagesState {
      return {
        overrides: [...overrides].map(([targetRepo, hash]) => ({ targetRepo, dockerfileHash: hash })),
        ...(baseRecord !== undefined && { base: baseRecord }),
        repos: [...records].map(([targetRepo, record]) => ({ targetRepo, ...record })),
        ...(rebuilds.size > 0 && { rebuilds: [...rebuilds].map(([targetRepo, rebuilt]) => ({ targetRepo, ...rebuilt })) }),
      };
    },

    restore(state: SandboxImagesState | undefined): void {
      overrides.clear();
      for (const { targetRepo, dockerfileHash: hash } of state?.overrides ?? []) overrides.set(targetRepo, hash);
      baseRecord = state?.base;
      records.clear();
      for (const { targetRepo, ...record } of state?.repos ?? []) records.set(targetRepo, record);
      rebuilds.clear();
      for (const { targetRepo, ...rebuilt } of state?.rebuilds ?? []) rebuilds.set(targetRepo, rebuilt);
    },
  };
}

export type SandboxImageChoice = ReturnType<typeof createSandboxImages>;

/**
 * The repos' states, saying which repo's changed on every set or delete that
 * changes it, except a first look that finds nothing to wait for (the Base
 * image, or its image already built): the start of every repo's first Run
 * stays quiet, and its page reads it when opened. It wraps a Map rather than
 * extending one, so `set` and `delete` are its only ways to change a state
 * and none skips telling the Surfaces.
 */
class RepoStates {
  readonly #states = new Map<string, RepoState>();
  readonly #changed: (targetRepo: string) => void;

  constructor(changed: (targetRepo: string) => void) {
    this.#changed = changed;
  }

  get(targetRepo: string): RepoState | undefined {
    return this.#states.get(targetRepo);
  }

  has(targetRepo: string): boolean {
    return this.#states.has(targetRepo);
  }

  /** Sets the repo's state, telling the Surfaces unless nothing changed or it is a first look that found nothing to wait for. */
  set(targetRepo: string, state: RepoState): void {
    const before = this.#states.get(targetRepo);
    this.#states.set(targetRepo, state);
    const quiet = before === undefined && (state.state === "base" || state.state === "own");
    if (!quiet && JSON.stringify(before) !== JSON.stringify(state)) this.#changed(targetRepo);
  }

  /** Forgets the repo's state, so it is looked at afresh, telling the Surfaces if it had one. */
  delete(targetRepo: string): void {
    if (this.#states.delete(targetRepo)) this.#changed(targetRepo);
  }
}

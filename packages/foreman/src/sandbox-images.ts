import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { SandboxBuildFailedItem } from "./inbox.ts";
import type { SandboxImageBuild, SandboxImages } from "./ports/index.ts";
import { BASE_IMAGE_REPOSITORY } from "./ports/sandbox-images.ts";
import { errorText } from "./text.ts";

/** What the sandbox images need from the Foreman that hosts them. */
export interface SandboxImagesHost extends Pick<ForemanContext, "serially" | "openInboxItem" | "closeInboxItem" | "inbox"> {
  readonly images: SandboxImages;
  /** FACTORY_SANDBOX_IMAGE: when set, every Run uses it and the factory builds nothing. */
  readonly override?: string;
  /** New Runs may start again: start the Runs that waited, and dispatch every Frontier. */
  resume(): Promise<void>;
}

/** Why a Run waits while the Base image builds, as an Order's conversation says it. */
export const BASE_IMAGE_BUILDING =
  "The factory is building its sandbox base image, so the Order's next Run waits until it's built (a first build takes a few minutes).";

/** Why a Run waits while the Base image's build has failed, as an Order's conversation says it. */
export const BASE_IMAGE_FAILED = "The sandbox base image failed to build, so the Order's next Run waits until you retry it from the Inbox.";

/**
 * Which sandbox image each Run starts in (ADR-0018). For now that is the
 * Base image for every Target Repo: ensured when the Foreman starts (reused
 * when its hash has an image, built otherwise), and every new Run waits,
 * factory-wide, until it exists. A failed or timed-out build opens one
 * SandboxBuildFailed item, with Retry only; while it is open every Run still
 * waits, no attempt is counted, and a restart keeps it (and builds nothing
 * until Retry). FACTORY_SANDBOX_IMAGE (`override`) wins for every Run and
 * nothing is built.
 *
 * `imageFor(targetRepo)` is where each repo's own image will be chosen: the
 * Repo image, built on the Base image, from the repo's `.sandcastle/Dockerfile`.
 */
export function createSandboxImages(host: SandboxImagesHost) {
  /** Where the Base image is: being looked for or built, built (its tag), or failed (its item is open). */
  let base: { readonly state: "building" } | { readonly state: "ready"; readonly image: string } | { readonly state: "failed" } = { state: "building" };

  function failedItem(): SandboxBuildFailedItem | undefined {
    return host.inbox().find((item): item is SandboxBuildFailedItem => item.kind === "SandboxBuildFailed");
  }

  /** Builds the Base image in the background; its outcome is handled in turn with the Foreman's commands and Run events. */
  function build(): void {
    base = { state: "building" };
    void host.images
      .ensureBase()
      .catch((error: unknown): SandboxImageBuild => ({ ok: false, image: BASE_IMAGE_REPOSITORY, error: errorText(error), logTail: "" }))
      .then((result) => host.serially(() => built(result)))
      .catch((error: unknown) => console.error("Foreman could not take the sandbox base image's build", error));
  }

  async function built(result: SandboxImageBuild): Promise<void> {
    if (result.ok) {
      base = { state: "ready", image: result.image };
      await host.resume();
      return;
    }
    base = { state: "failed" };
    console.error(`The sandbox base image ${result.image} failed to build: ${result.error}`);
    if (failedItem() !== undefined) return;
    await host.openInboxItem({
      kind: "SandboxBuildFailed",
      title: result.timedOut
        ? "The sandbox base image didn't build within 20 minutes. Every Run waits until you retry."
        : "The sandbox base image failed to build. Every Run waits until you retry.",
      image: result.image,
      error: result.error,
      logTail: result.logTail,
      ...(result.timedOut && { timedOut: true }),
    });
  }

  return {
    /**
     * At the Foreman's start (in recovery, before any Run starts): with
     * FACTORY_SANDBOX_IMAGE, that; with a failed build's item still open,
     * nothing until Retry; with the Base image built for the current
     * definition, that; otherwise it is built, and Runs wait.
     */
    async start(): Promise<void> {
      if (host.override !== undefined) {
        base = { state: "ready", image: host.override };
        const failed = failedItem();
        if (failed !== undefined) await host.closeInboxItem(failed, { outcome: "Withdrawn", comment: `FACTORY_SANDBOX_IMAGE is set, so every Run uses ${host.override}.` });
        return;
      }
      if (failedItem() !== undefined) {
        base = { state: "failed" };
        return;
      }
      let found: string | undefined;
      try {
        found = await host.images.builtBase();
      } catch (error) {
        console.error("Foreman could not look for the sandbox base image; it builds it", error);
      }
      if (found !== undefined) base = { state: "ready", image: found };
      else build();
    },

    /** Why no new Run may start anywhere for want of the Base image, or undefined when it is built. */
    newRunsWait(): string | undefined {
      if (base.state === "ready") return undefined;
      return base.state === "failed" ? BASE_IMAGE_FAILED : BASE_IMAGE_BUILDING;
    },

    /** The image a new Run (or test run) on `targetRepo` starts in, or undefined while there is none to start in. */
    imageFor(_targetRepo: string): string | undefined {
      return base.state === "ready" ? base.image : undefined;
    },

    /** Retry builds the Base image again; there is nothing to reject. */
    async resolve(item: SandboxBuildFailedItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      if (command.decision !== "approve") return { ok: false, error: "A failed sandbox image build can only be retried." };
      await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
      build();
      return { ok: true };
    },
  };
}

export type SandboxImageChoice = ReturnType<typeof createSandboxImages>;

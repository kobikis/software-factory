import { errorText, repoImageRequest, type RepoHost, type SandboxImageBuild, type SandboxImages } from "@software-factory/foreman";

/** The images' part a Benchmark uses without a Foreman. */
export type TaskImages = Pick<SandboxImages, "ensureBase" | "ensureRepo">;

/** An image, or why there is none, with the end of its build's log. */
export type TaskImage = { readonly ok: true; readonly image: string } | { readonly ok: false; readonly reason: string; readonly logTail: string };

/**
 * Gives a copy's sandbox image, as a Foreman would choose it: built from the
 * copy's `.sandcastle/Dockerfile` and Warm step on the Base image, or the Base
 * image without one. The Base image is asked for once, so a build that failed
 * isn't tried again for every task.
 */
export function taskImages(images: TaskImages, repoHost: Pick<RepoHost, "readFile" | "listFiles">): (targetRepo: string) => Promise<TaskImage> {
  let base: Promise<SandboxImageBuild> | undefined;
  return async (targetRepo) => {
    try {
      const baseImage = await (base ??= images.ensureBase());
      if (!baseImage.ok) return failed("The sandbox base image isn't there", baseImage);
      const request = await repoImageRequest(repoHost, targetRepo, baseImage.image);
      if (request === undefined) return { ok: true, image: baseImage.image };
      const repoImage = await images.ensureRepo(request);
      return repoImage.ok ? { ok: true, image: repoImage.image } : failed("Its sandbox image isn't there", repoImage);
    } catch (error) {
      return { ok: false, reason: `Its sandbox image couldn't be made: ${errorText(error)}`, logTail: "" };
    }
  };
}

function failed(what: string, build: Extract<SandboxImageBuild, { ok: false }>): TaskImage {
  return { ok: false, reason: `${what}: ${build.error}`, logTail: build.logTail };
}

import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  evidenceContentType,
  evidencePathSegments,
  isEvidenceRunId,
  type EvidenceContent,
  type EvidenceFile,
  type EvidenceStore,
} from "@software-factory/foreman";

/**
 * Verifier Runs' evidence in a host folder: one folder per Run under `root`,
 * which the runner makes (`folderFor`) and mounts into the Run's sandbox. The
 * agent writes there; the factory only reads, and removes a Run's folder when
 * its Order is deleted. Only regular files count: a
 * symbolic link the agent leaves is neither listed nor read, since on the host
 * it could point anywhere.
 */
export class DirectoryEvidenceStore implements EvidenceStore {
  readonly #root: string;

  constructor(options: { readonly root: string }) {
    this.#root = options.root;
  }

  /** Makes the Run's empty evidence folder, if it isn't there yet, and returns its path. */
  async folderFor(runId: string): Promise<string> {
    if (!isEvidenceRunId(runId)) throw new Error(`Not a Run id for an evidence folder: ${JSON.stringify(runId)}`);
    const folder = join(this.#root, runId);
    await mkdir(folder, { recursive: true });
    return folder;
  }

  async list(runId: string): Promise<readonly EvidenceFile[]> {
    if (!isEvidenceRunId(runId)) return [];
    const files: EvidenceFile[] = [];
    await this.#walk(join(this.#root, runId), [], files);
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async read(runId: string, path: string): Promise<EvidenceContent | undefined> {
    const segments = evidencePathSegments(path);
    if (!isEvidenceRunId(runId) || segments === undefined) return undefined;
    // No segment on the way may be a symbolic link, and the file must be a regular one.
    let current = join(this.#root, runId);
    for (const segment of segments) {
      current = join(current, segment);
      const stat = await lstat(current).catch(() => undefined);
      if (stat === undefined || stat.isSymbolicLink()) return undefined;
    }
    const stat = await lstat(current);
    if (!stat.isFile()) return undefined;
    return { contentType: evidenceContentType(path), content: new Uint8Array(await readFile(current)) };
  }

  async remove(runId: string): Promise<void> {
    if (!isEvidenceRunId(runId)) return;
    // rm never follows a symbolic link the agent left: it removes the link itself.
    await rm(join(this.#root, runId), { recursive: true, force: true });
  }

  async #walk(folder: string, prefix: readonly string[], into: EvidenceFile[]): Promise<void> {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const segments = [...prefix, entry.name];
      if (entry.isDirectory()) await this.#walk(join(folder, entry.name), segments, into);
      else if (entry.isFile()) {
        const path = segments.join("/");
        const { size } = await lstat(join(folder, entry.name));
        into.push({ path, contentType: evidenceContentType(path), size });
      }
    }
  }
}

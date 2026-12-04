import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { StateStore } from "../ports/state-store.ts";

/**
 * The checkpoint as one JSON file in the factory's data folder (ADR-0009).
 * A save writes a temp file beside it, flushes it to disk and renames it over
 * the old one, so a crash mid-save leaves the previous checkpoint whole. The
 * file and its folder are the owner's alone. A file that can't be read is set
 * aside, not overwritten, and the factory starts empty.
 */
export class FileStateStore implements StateStore {
  readonly #path: string;

  constructor(options: { readonly path: string }) {
    this.#path = options.path;
  }

  async load(): Promise<unknown> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      const aside = `${this.#path}.unreadable-${new Date().toISOString().replaceAll(":", "-")}`;
      await rename(this.#path, aside);
      console.error(`The factory's checkpoint ${this.#path} couldn't be read, so it was set aside as ${aside}`, error);
      return undefined;
    }
  }

  async save(state: unknown): Promise<void> {
    const dir = dirname(this.#path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `.${basename(this.#path)}.${randomUUID()}.tmp`);
    const file = await open(temp, "w", 0o600);
    try {
      await file.writeFile(JSON.stringify(state), "utf8");
      await file.sync();
    } catch (error) {
      await file.close();
      await rm(temp, { force: true });
      throw error;
    }
    await file.close();
    await rename(temp, this.#path);
  }
}

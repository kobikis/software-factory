import { isBrainFolder, isBrainPagePath } from "@software-factory/foreman";
import { posix } from "node:path";

/** The browser URL for a Brain page: a folder's index opens the folder. */
export function brainHref(path: string): string {
  if (path === "index.md") return "/brain";
  return `/brain/${path.endsWith("/index.md") ? path.slice(0, -"/index.md".length) : path}`;
}

const EXTERNAL = /^(https?|mailto|memory):/i;

/** Where a link on the Brain page `from` leads: another Brain page, an outside page, or nowhere. */
export function resolveBrainLink(target: string, from: string): { url: string; external: boolean } | undefined {
  if (EXTERNAL.test(target)) return { url: target, external: true };
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) return undefined;
  const resolved = posix.normalize(posix.join(posix.dirname(from), target.replace(/#.*$/, "")));
  if (isBrainPagePath(resolved)) return { url: brainHref(resolved), external: false };
  if (resolved !== "." && isBrainFolder(resolved)) return { url: `/brain/${resolved.replace(/\/$/, "")}`, external: false };
  return undefined;
}

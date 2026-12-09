import { crc32, inflateRawSync } from "node:zlib";
import type { SkillFile } from "./ports/index.ts";

/**
 * How big an uploaded zip may be, and what it may unpack to, before the
 * Skill's own limits apply to the files kept. Looser than SKILL_LIMITS since a
 * zip also carries folders and dot-files (macOS's `__MACOSX/._*`) the Skill
 * doesn't keep, but tight enough that unpacking can't fill the factory's memory.
 */
export const ZIP_LIMITS = { archiveBytes: 4 * 1024 * 1024, entries: 1000, unpackedBytes: 4 * 1024 * 1024 } as const;

export type UnpackResult = { readonly ok: true; readonly files: readonly SkillFile[] } | { readonly ok: false; readonly error: string };

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_DIRECTORY = 0x06054b50;
const UNIX = 3;
const FILE_TYPE = 0o170000;
const SYMLINK = 0o120000;
const DIRECTORY = 0o040000;

/**
 * Why a path in an upload can't be part of a Skill, or undefined: an absolute
 * path, a `..` step, or nothing at all. Backslashes count as separators, as
 * Windows tools write them.
 */
export function uploadPathProblem(path: string): string | undefined {
  const shown = JSON.stringify(path);
  if (path.includes("\0")) return `The upload has a file named ${shown} with a NUL in it.`;
  const slashed = path.replaceAll("\\", "/");
  if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) return `The upload has an absolute path, ${shown}. A Skill's paths are relative to its folder.`;
  if (slashed.split("/").includes("..")) return `The upload has a path with "..", ${shown}. A Skill can't reach outside its folder.`;
  if (uploadPath(path) === "") return `The upload has a file with no name.`;
  return undefined;
}

/** A path from an upload, tidied: forward slashes, no empty or `.` steps. */
export function uploadPath(path: string): string {
  return path
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}

/**
 * The files in a zip, unpacked in the factory's own process. It refuses a zip
 * with a link, an absolute path or a `..` path, saying which, and anything it
 * can't read exactly: encryption, ZIP64, compression other than deflate, or an
 * entry whose size or checksum doesn't match what the zip says. Folders are
 * left out; a file's executable bit comes from its Unix mode.
 */
export function unpackZip(zip: Uint8Array): UnpackResult {
  if (zip.length > ZIP_LIMITS.archiveBytes) return refuse(`The zip is ${megabytes(zip.length)}; an upload may be at most ${megabytes(ZIP_LIMITS.archiveBytes)}.`);
  const bytes = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = endOfDirectory(bytes);
  if (end === undefined) return refuse("That isn't a zip file the factory can read.");
  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  const start = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0) return refuse("The zip is split across several files; upload it as one.");
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) return refuse("The zip uses ZIP64, which a Skill never needs; zip it again without it.");
  if (count > ZIP_LIMITS.entries) return refuse(`The zip has ${count} entries; an upload may have at most ${ZIP_LIMITS.entries}.`);
  if (start + size > end) return refuse("The zip's directory is damaged.");

  const entries: Entry[] = [];
  let at = start;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== CENTRAL_HEADER) return refuse("The zip's directory is damaged.");
    const nameLength = bytes.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (next > end) return refuse("The zip's directory is damaged.");
    const unix = bytes.readUInt8(at + 5) === UNIX;
    entries.push({
      name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)),
      flags: bytes.readUInt16LE(at + 8),
      method: bytes.readUInt16LE(at + 10),
      crc: bytes.readUInt32LE(at + 16),
      compressedSize: bytes.readUInt32LE(at + 20),
      size: bytes.readUInt32LE(at + 24),
      mode: unix ? bytes.readUInt32LE(at + 38) >>> 16 : 0,
      directoryAttribute: (bytes.readUInt32LE(at + 38) & 0x10) !== 0,
      offset: bytes.readUInt32LE(at + 42),
    });
    at = next;
  }

  // What could reach outside the Skill's folder is refused first, by name.
  for (const entry of entries) {
    if ((entry.mode & FILE_TYPE) === SYMLINK) return refuse(`The zip has a link, ${JSON.stringify(entry.name)}. A Skill's files must be its own, not links.`);
    const problem = uploadPathProblem(entry.name);
    if (problem !== undefined) return refuse(problem.replace("The upload", "The zip"));
  }
  const unpacked = entries.reduce((total, entry) => total + entry.size, 0);
  if (unpacked > ZIP_LIMITS.unpackedBytes) return refuse(`The zip unpacks to ${megabytes(unpacked)}; an upload may unpack to at most ${megabytes(ZIP_LIMITS.unpackedBytes)}.`);

  const files: SkillFile[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (isFolder(entry)) continue;
    const path = uploadPath(entry.name);
    if (seen.has(path)) return refuse(`The zip has ${JSON.stringify(path)} twice.`);
    seen.add(path);
    if ((entry.flags & 0x1) !== 0) return refuse(`The zip is encrypted (${JSON.stringify(path)}); zip it again without a password.`);
    const content = contents(bytes, entry, end);
    if (typeof content === "string") return refuse(`The zip's ${JSON.stringify(path)} ${content}`);
    files.push({ path, bytes: new Uint8Array(content), ...((entry.mode & 0o111) !== 0 && { executable: true }) });
  }
  return { ok: true, files };
}

interface Entry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  /** Its Unix mode, or 0 when the zip was made elsewhere. */
  readonly mode: number;
  readonly directoryAttribute: boolean;
  readonly offset: number;
}

function isFolder(entry: Entry): boolean {
  return entry.name.endsWith("/") || entry.name.endsWith("\\") || (entry.mode & FILE_TYPE) === DIRECTORY || (entry.directoryAttribute && entry.size === 0);
}

/** An entry's bytes, checked against its size and checksum, or what's wrong with it. */
function contents(bytes: Buffer, entry: Entry, end: number): Buffer | string {
  const at = entry.offset;
  if (at + 30 > end || bytes.readUInt32LE(at) !== LOCAL_HEADER) return "can't be found in the zip.";
  const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
  if (start + entry.compressedSize > end) return "runs past the end of the zip.";
  const stored = bytes.subarray(start, start + entry.compressedSize);
  let data: Buffer;
  if (entry.method === 0) data = stored;
  else if (entry.method === 8) {
    try {
      data = inflateRawSync(stored, { maxOutputLength: Math.max(entry.size, 1) });
    } catch {
      return "doesn't unpack to the size the zip says.";
    }
  } else return `is compressed in a way the factory doesn't read (method ${entry.method}); zip it again with the usual deflate.`;
  if (data.length !== entry.size) return "doesn't unpack to the size the zip says.";
  if (crc32(data) !== entry.crc) return "is damaged: its checksum doesn't match.";
  return data;
}

/** Where the end-of-directory record starts: within the last 64 KB, as its comment may be that long. */
function endOfDirectory(bytes: Buffer): number | undefined {
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (bytes.readUInt32LE(at) === END_OF_DIRECTORY) return at;
  }
  return undefined;
}

function refuse(error: string): UnpackResult {
  return { ok: false, error };
}

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`;
}

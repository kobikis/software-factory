import { isSkillLibraryName, ZIP_LIMITS, type SkillLibrary, type SkillLibraryName, type SkillOrigin, type SkillRefusal } from "@software-factory/foreman";
import { jsonBody as anyJsonBody } from "./json-request";

/**
 * The most a Skills request may carry: a zip at its limit, in base64 (4 MB is
 * about 5.6 MB), with room for the JSON around it, or a folder of the same
 * size. Bigger is refused before it is read, so an upload can't fill the
 * factory's memory before the Skill's own limits are checked.
 */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

function jsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  return anyJsonBody(request, {
    maxBytes: MAX_BODY_BYTES,
    tooBig: `The upload is too big: a zip may be at most ${ZIP_LIMITS.archiveBytes / (1024 * 1024)} MB, and a Skill at most 1 MB.`,
  });
}

/**
 * The Skill Library's routes (`/api/skills/*`): the Skill Library through the
 * Foreman, its two libraries (`factory` and `assistant`) named in each
 * request. JSON only, so another site's plain form can't post to them; the
 * owner's login in front of every `/api/*` route (proxy.ts) refuses anyone
 * else, so every write here is the owner's. Refusals are in words: 404 for a
 * Skill (or a library) there is none of, 400 for anything else it refused.
 */
export function skillsApi(library: () => SkillLibrary) {
  return {
    /** GET /api/skills: Factory skills, Assistant skills and the Built-in skills. */
    async list(): Promise<Response> {
      return Response.json({ ok: true, ...(await library().list()) });
    },

    /**
     * POST /api/skills/review `{library, link}` or `{library, upload}`: fetches
     * a Skill from GitHub, or unpacks an upload, and checks it for that
     * library, saving nothing.
     */
    async review(request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      const into = libraryOf(body);
      if (typeof into !== "string") return into;
      const origin = originOf(body);
      return answer("error" in origin ? { ok: false, error: origin.error } : await library().review(into, origin));
    },

    /**
     * POST /api/skills `{library, link, commit}` or `{library, upload, hash}`:
     * saves the reviewed Skill into that library at that commit or content
     * hash, disabled (and a Factory skill for nobody).
     */
    async add(request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      const into = libraryOf(body);
      if (typeof into !== "string") return into;
      const origin = originOf(body);
      return answer("error" in origin ? { ok: false, error: origin.error } : await library().add(into, origin));
    },

    /** PUT /api/skills/factory/<name>/audience `{audience}`: which factory agents a Factory skill is for. */
    async aim(from: string, name: string, request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      return answer(await library().aim(from as SkillLibraryName, name, body.audience));
    },

    /** PUT /api/skills/<library>/<name>/enabled `{enabled}`: the Enable switch. */
    async enable(from: string, name: string, request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      return answer(await library().setEnabled(from as SkillLibraryName, name, body.enabled as boolean));
    },

    /**
     * POST /api/skills/<library>/<name>/update `{}` (Check for update, a
     * GitHub Skill) or `{upload}` (Upload new version, an uploaded Skill): the
     * new version and which files change, saving nothing.
     */
    async checkUpdate(from: string, name: string, request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      const origin = body.upload === undefined ? undefined : originOf(body);
      if (origin !== undefined && "error" in origin) return answer({ ok: false, error: origin.error });
      return answer(await library().checkUpdate(from as SkillLibraryName, name, origin));
    },

    /**
     * POST /api/skills/<library>/<name>/update/approve `{commit}` or `{upload,
     * hash}`: saves the version the owner checked, keeping whether the Skill
     * is enabled and who it's for.
     */
    async approveUpdate(from: string, name: string, request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      const origin: SkillOrigin | { error: string } =
        body.upload === undefined ? { kind: "github", link: "", ...(body.commit !== undefined && { commit: text(body.commit) }) } : originOf(body);
      if ("error" in origin) return answer({ ok: false, error: origin.error });
      return answer(await library().approveUpdate(from as SkillLibraryName, name, origin));
    },

    /** DELETE /api/skills/<library>/<name> `{}`: removes the Skill in one Brain commit, which git keeps. */
    async remove(from: string, name: string, request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      return answer(await library().remove(from as SkillLibraryName, name));
    },
  };
}

/** The library a new Skill goes into, from the request, or the refusal. */
function libraryOf(body: Record<string, unknown>): SkillLibraryName | Response {
  if (isSkillLibraryName(body.library)) return body.library;
  return Response.json({ ok: false, error: 'Choose the library the Skill goes into: Factory skills ("factory") or Assistant skills ("assistant").' }, { status: 400 });
}

/**
 * Where a Skill comes from, from the request: `{link, commit?}` for GitHub, or
 * `{upload, hash?}` where `upload` is `{zip}` (base64) or a folder's
 * `{files: [{path, content}]}` (each base64; browsers keep no executable bit).
 */
function originOf(body: Record<string, unknown>): SkillOrigin | { error: string } {
  if (body.upload === undefined) return { kind: "github", link: text(body.link), ...(body.commit !== undefined && { commit: text(body.commit) }) };
  const upload = (typeof body.upload === "object" && body.upload !== null ? body.upload : {}) as { zip?: unknown; files?: unknown };
  const hash = body.hash !== undefined ? { hash: text(body.hash) } : {};
  if (upload.zip !== undefined) {
    const zip = fromBase64(upload.zip);
    return zip === undefined ? { error: "The zip must be sent as base64." } : { kind: "upload", zip, ...hash };
  }
  if (!Array.isArray(upload.files)) return { error: "Upload a folder or a zip with a SKILL.md." };
  const files = [];
  for (const file of upload.files as { path?: unknown; content?: unknown }[]) {
    const bytes = fromBase64(file?.content);
    if (typeof file?.path !== "string" || bytes === undefined) return { error: "Each uploaded file needs a path and its content as base64." };
    files.push({ path: file.path, bytes });
  }
  return { kind: "upload", files, ...hash };
}

function fromBase64(value: unknown): Uint8Array | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) return undefined;
  return new Uint8Array(Buffer.from(value, "base64"));
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function answer(result: { readonly ok: true } | SkillRefusal): Response {
  if (result.ok) return Response.json(result);
  return Response.json({ ok: false, error: result.error }, { status: result.missing ? 404 : 400 });
}

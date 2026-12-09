import type { SkillLibrary, SkillRefusal } from "@software-factory/foreman";
import { jsonBody } from "./json-request";

/**
 * Settings → Skills' routes (`/api/skills/*`): the Skill Library through the
 * Foreman. JSON only, so another site's plain form can't post to them; the
 * owner's login in front of every `/api/*` route (proxy.ts) refuses anyone
 * else, so every write here is the owner's. Refusals are in words: 404 for a
 * Skill the library doesn't have, 400 for anything else it refused.
 */
export function skillsApi(library: () => SkillLibrary) {
  return {
    /** GET /api/skills: the library and the Built-in skills. */
    async list(): Promise<Response> {
      return Response.json({ ok: true, ...(await library().list()) });
    },

    /** POST /api/skills/review `{link}`: fetches a Skill from GitHub and checks it, saving nothing. */
    async review(request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      return answer(await library().review({ kind: "github", link: text(body.link) }));
    },

    /** POST /api/skills `{link, commit}`: saves the reviewed Skill at that commit, disabled and for nobody. */
    async add(request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      return answer(await library().add({ kind: "github", link: text(body.link), ...(body.commit !== undefined && { commit: text(body.commit) }) }));
    },

    /** PUT /api/skills/<name>/audience `{factory, assistant}`: who the Skill is for. */
    async aim(name: string, request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      return answer(await library().aim(name, { factory: body.factory, assistant: body.assistant }));
    },

    /** PUT /api/skills/<name>/enabled `{enabled}`: the Enable switch. */
    async enable(name: string, request: Request): Promise<Response> {
      const body = await jsonBody(request);
      if (body instanceof Response) return body;
      return answer(await library().setEnabled(name, body.enabled as boolean));
    },
  };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function answer(result: { readonly ok: true } | SkillRefusal): Response {
  if (result.ok) return Response.json(result);
  return Response.json({ ok: false, error: result.error }, { status: result.missing ? 404 : 400 });
}

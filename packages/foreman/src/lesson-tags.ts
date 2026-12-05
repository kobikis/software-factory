import { TICKET_ROLES } from "./tickets.ts";

/**
 * The tags on a Brain lesson: who it's for (its audience) and which areas of
 * code it applies to. Plain values, so browser code can import them from
 * `@software-factory/foreman/client`.
 */

/** The audience that reaches every Run. */
export const EVERYONE = "everyone";

/** The area that matches every Ticket. */
export const ALL_AREAS = "all";

/** The kinds of Run a lesson can be for, whatever their Role. */
export const RUN_AUDIENCES = ["pm", "implementer", "reviewer", "verifier"] as const;

/** The Lenses: Reviewers chosen by risk and by what a Ticket touches. A lesson can be for one. */
export const LENS_AUDIENCES = ["security", "privacy", "doubt"] as const;

/** Every audience a lesson can name: a kind of Run, a Role, a Lens, or everyone. */
export const LESSON_AUDIENCES = [...RUN_AUDIENCES, ...TICKET_ROLES, ...LENS_AUDIENCES, EVERYONE] as const;

export type LessonAudience = (typeof LESSON_AUDIENCES)[number];

/** The areas of code a Ticket can touch, as Lenses use them, or all of them. */
export const LESSON_AREAS = ["auth", "data", "api", "infra", "deps", "ui", ALL_AREAS] as const;

export type LessonArea = (typeof LESSON_AREAS)[number];

/** How each audience reads to the owner. */
export const LESSON_AUDIENCE_LABELS: Readonly<Record<LessonAudience, string>> = {
  pm: "PM",
  implementer: "Implementers",
  reviewer: "Reviewers",
  verifier: "Verifier",
  backend: "backend",
  frontend: "frontend",
  data: "data",
  devops: "devops",
  security: "security Lens",
  privacy: "privacy Lens",
  doubt: "doubt Lens",
  everyone: "everyone",
};

/** A lesson's tags, each list in canonical order and never empty. */
export interface LessonTags {
  readonly audience: readonly LessonAudience[];
  readonly areas: readonly LessonArea[];
}

/** The tags of a lesson that names none: for everyone, in all areas. */
export const UNTAGGED: LessonTags = { audience: [EVERYONE], areas: [ALL_AREAS] };

/**
 * The tags from raw values, leniently: what each list knows, in canonical
 * order. A list naming `everyone` (or `all`), or nothing it knows, is just that.
 */
export function lessonTags(raw: { readonly audience?: unknown; readonly areas?: unknown }): LessonTags {
  return { audience: known(raw.audience, LESSON_AUDIENCES, EVERYONE).values, areas: known(raw.areas, LESSON_AREAS, ALL_AREAS).values };
}

/** The tags from untrusted values, strictly: a value it doesn't know is refused, saying which. Missing lists are everyone and all. */
export function parseLessonTags(raw: { readonly audience?: unknown; readonly areas?: unknown }): { ok: true; tags: LessonTags } | { ok: false; error: string } {
  const audience = known(raw.audience, LESSON_AUDIENCES, EVERYONE);
  if (audience.unknown.length > 0) {
    return { ok: false, error: `a lesson can't be for ${JSON.stringify(audience.unknown[0])}; its audience is any of ${LESSON_AUDIENCES.join(", ")}` };
  }
  const areas = known(raw.areas, LESSON_AREAS, ALL_AREAS);
  if (areas.unknown.length > 0) {
    return { ok: false, error: `a lesson can't apply to ${JSON.stringify(areas.unknown[0])}; its areas are any of ${LESSON_AREAS.join(", ")}` };
  }
  return { ok: true, tags: { audience: audience.values, areas: areas.values } };
}

/** The values of a list (or one string) that `allowed` has, in its order, and the rest. */
function known<T extends string>(raw: unknown, allowed: readonly T[], whole: T): { values: readonly T[]; unknown: string[] } {
  const items: readonly unknown[] = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  const named = new Set(items.map((value) => (typeof value === "string" ? value.trim().toLowerCase() : JSON.stringify(value))));
  named.delete("");
  const values = allowed.filter((value) => named.has(value));
  const unknown = [...named].filter((value) => !(allowed as readonly string[]).includes(value));
  return { values: values.length === 0 || values.includes(whole) ? [whole] : values, unknown };
}

/** The tags for the owner, one row each: who the lesson is for ("Implementers, backend") and its areas ("auth, api"). */
export function lessonTagRows(tags: LessonTags): readonly { readonly label: "For" | "Areas"; readonly value: string }[] {
  return [
    { label: "For", value: tags.audience.map((value) => LESSON_AUDIENCE_LABELS[value]).join(", ") },
    { label: "Areas", value: tags.areas.join(", ") },
  ];
}

/** One line for the owner: who the lesson is for and where it applies, e.g. "For Implementers, backend · Areas: auth, api". */
export function lessonTagsText(tags: LessonTags): string {
  const [audience, areas] = lessonTagRows(tags);
  return `For ${audience!.value} · Areas: ${areas!.value}`;
}

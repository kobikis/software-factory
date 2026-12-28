import { LENSES, reviewerName, type Lens } from "./lenses.ts";
import { TICKET_AREAS, TICKET_ROLES } from "./tickets.ts";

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

/** Every audience a lesson can name: a kind of Run, a Role, a Lens (lenses.ts), or everyone. */
export const LESSON_AUDIENCES = [...RUN_AUDIENCES, ...TICKET_ROLES, ...LENSES, EVERYONE] as const;

export type LessonAudience = (typeof LESSON_AUDIENCES)[number];

/** The areas of code a Ticket can touch (tickets.ts), as Lenses use them, or all of them. */
export const LESSON_AREAS = [...TICKET_AREAS, ALL_AREAS] as const;

export type LessonArea = (typeof LESSON_AREAS)[number];

/** How each audience reads to the owner; a Lens as its Reviewers are named ("security Lens"). */
export const LESSON_AUDIENCE_LABELS: Readonly<Record<LessonAudience, string>> = {
  pm: "PM",
  implementer: "Implementers",
  reviewer: "Reviewers",
  verifier: "Verifier",
  backend: "backend",
  frontend: "frontend",
  data: "data",
  devops: "devops",
  ...lensLabels(),
  everyone: "everyone",
};

function lensLabels(): Record<Lens, string> {
  const labels = {} as Record<Lens, string>;
  for (const lens of LENSES) labels[lens] = reviewerName(lens);
  return labels;
}

/** A lesson's tags, each list in canonical order and never empty. */
export interface LessonTags {
  readonly audience: readonly LessonAudience[];
  readonly areas: readonly LessonArea[];
}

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

/** The tags an agent's lesson asked for that the factory doesn't have, as it wrote them. */
export interface UnknownLessonTags {
  readonly audience: readonly string[];
  readonly areas: readonly string[];
}

/** The longest unknown tag kept whole, for the owner to read. */
const UNKNOWN_TAG_LIMIT = 40;

/**
 * The tags of a lesson an agent proposes: its Run ends before it could send
 * the lesson again, so an unknown tag never costs the lesson. The plural of a
 * known tag is that tag; any other unknown one is left out, and named so the
 * owner can aim the lesson.
 */
export function proposedLessonTags(raw: { readonly audience?: unknown; readonly areas?: unknown }): { readonly tags: LessonTags; readonly unknown?: UnknownLessonTags } {
  const audience = known(raw.audience, LESSON_AUDIENCES, EVERYONE, true);
  const areas = known(raw.areas, LESSON_AREAS, ALL_AREAS, true);
  const tags = { audience: audience.values, areas: areas.values };
  if (audience.unknown.length + areas.unknown.length === 0) return { tags };
  const short = (tag: string) => (tag.length <= UNKNOWN_TAG_LIMIT ? tag : `${tag.slice(0, UNKNOWN_TAG_LIMIT - 1)}…`);
  return { tags, unknown: { audience: audience.unknown.map(short), areas: areas.unknown.map(short) } };
}

/** What a lesson's Inbox item says of the tags it asked for that the factory doesn't have; undefined when there are none. */
export function unknownLessonTagsNote(unknown: UnknownLessonTags | undefined): string | undefined {
  if (unknown === undefined) return undefined;
  const named = (noun: string, nouns: string, tags: readonly string[]) => (tags.length === 0 ? [] : [`${tags.length === 1 ? noun : nouns} ${tags.map((tag) => `"${tag}"`).join(", ")}`]);
  const tags = [...named("audience", "audiences", unknown.audience), ...named("area", "areas", unknown.areas)];
  return `Left out, as the factory has no such tag: ${tags.join("; ")}. Check who reads it and its areas before you approve.`;
}

/** The values of a list (or one string) that `allowed` has, in its order, and the rest. `plurals`: a known value's plural is that value. */
function known<T extends string>(raw: unknown, allowed: readonly T[], whole: T, plurals = false): { values: readonly T[]; unknown: string[] } {
  const items: readonly unknown[] = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  const pluralOf = (value: string) => (plurals ? allowed.find((tag) => value === `${tag}s` || value === tag.replace(/y$/, "ies")) : undefined);
  const written = items.map((value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().toLowerCase() : JSON.stringify(value)));
  const named = new Set(written.map((value) => pluralOf(value) ?? value));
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

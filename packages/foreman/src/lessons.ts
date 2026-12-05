import { BRAIN_PATHS } from "./brain.ts";
import { ALL_AREAS, EVERYONE, lessonTags, type LessonArea, type LessonAudience, type LessonTags } from "./lesson-tags.ts";
import { PM_ROLE, RETRO_ROLE, VERIFIER_ROLE } from "./phase-roles.ts";
import type { BrainStore } from "./ports/index.ts";

/**
 * Aimed lessons: each Brain lesson says who it's for (its audience) and which
 * areas of code it applies to, and each Run's prompt carries only its own.
 */

/** A lesson page as read from the Brain's `lessons/` folder. */
export interface BrainLesson {
  readonly path: string;
  readonly title: string;
  /** Markdown: the lesson itself, without its title, front matter or the Foreman's bookkeeping lines. */
  readonly text: string;
  /** Who it's for. A lesson that predates tags is for everyone. */
  readonly audience: readonly LessonAudience[];
  /** Which areas of code it applies to. A lesson that predates tags applies to all. */
  readonly areas: readonly LessonArea[];
  /** How often the mistake it warns about came back after it was learned. */
  readonly recurrences: number;
  /** ISO-8601, when the owner approved it, if the page says. */
  readonly learnedAt?: string;
}

/** Who a Run is, as lessons are aimed: its audiences, and its Ticket's areas when it works on a Ticket. */
export interface LessonReader {
  /** E.g. ["implementer", "backend"]. A lesson for `everyone` reaches every Run. */
  readonly audiences: readonly string[];
  /** The areas of the Ticket the Run works on. None for a Run that works for the whole Order, which reads lessons for any area. */
  readonly areas?: readonly string[];
}

/** The most lessons one Run's prompt carries. */
export const LESSON_LIMIT = 12;

/**
 * The lessons a Run reads: those for its audiences or for everyone, on a
 * Ticket only those for the Ticket's areas or all areas, the most-recurring
 * first, then the newest, at most `limit`.
 */
export function selectLessons(lessons: readonly BrainLesson[], reader: LessonReader, limit = LESSON_LIMIT): BrainLesson[] {
  const audiences = new Set<string>([EVERYONE, ...reader.audiences]);
  const areas = reader.areas === undefined ? undefined : new Set<string>([ALL_AREAS, ...reader.areas]);
  return lessons
    .filter(
      (candidate) =>
        candidate.audience.some((audience) => audiences.has(audience)) &&
        (areas === undefined || candidate.areas.some((area) => areas.has(area))),
    )
    .sort((a, b) => b.recurrences - a.recurrences || (b.learnedAt ?? "").localeCompare(a.learnedAt ?? "") || b.path.localeCompare(a.path))
    .slice(0, limit);
}

/** True for a lesson's own page, as opposed to the lessons index or another page. */
export function isLessonPage(path: string): boolean {
  return path.startsWith(`${BRAIN_PATHS.lessons}/`) && path !== `${BRAIN_PATHS.lessons}/index.md`;
}

/** The lines the Foreman writes under a lesson's title: when it was learned and from which Order. */
const BOOKKEEPING = /^(?:- (?:Learned|Order): .*\n)+\n?/;

/** A page's front matter: `key: value` lines between `---` lines at its very top. */
const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n/;

/**
 * The front matter a lesson page starts with: its tags, and how often the
 * mistake it warns about recurred (0 when it's new).
 */
export function lessonFrontMatter(tags: LessonTags, recurrences = 0): string {
  return ["---", `audience: ${tags.audience.join(", ")}`, `areas: ${tags.areas.join(", ")}`, `recurrences: ${recurrences}`, "---", ""].join("\n");
}

/** A page's front matter as fields, and the page without it. */
export function splitFrontMatter(page: string): { fields: Readonly<Record<string, string>>; body: string } {
  const match = FRONT_MATTER.exec(page);
  if (!match) return { fields: {}, body: page };
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const field = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (field) fields[field[1]!] = field[2]!.trim();
  }
  return { fields, body: page.slice(match[0].length) };
}

function list(value: string | undefined): string[] {
  return value === undefined ? [] : value.split(",").map((item) => item.trim());
}

/**
 * A lesson page as the Foreman reads it. Front matter carries its tags and
 * how often it recurred; a page from before tags is for everyone, in all
 * areas. A tag it doesn't know is dropped, never the lesson.
 */
export function readLessonPage(path: string, page: string): BrainLesson {
  const { fields, body } = splitFrontMatter(page);
  const { audience, areas } = lessonTags({ audience: list(fields.audience), areas: list(fields.areas) });
  const title = /^#\s+(.+?)\s*$/m.exec(body)?.[1] ?? path;
  const text = body
    .replace(/^\s*#\s+.+\n*/, "")
    .replace(BOOKKEEPING, "")
    .trim();
  const recurrences = Number(fields.recurrences);
  const learnedAt = /^- Learned: (\S+)/m.exec(body)?.[1];
  return {
    path,
    title,
    text,
    audience,
    areas,
    recurrences: Number.isInteger(recurrences) && recurrences > 0 ? recurrences : 0,
    ...(learnedAt !== undefined && { learnedAt }),
  };
}

/**
 * Who a Run is, as lessons are aimed. The PM reads the PM's lessons; the
 * Verifier the Verifier's; a Reviewer (or a Lens, a Reviewer by risk) the
 * Reviewers' and its Role's or Lens's; any other Run, an Implementer's or
 * Onboarding's, the Implementers' and its Ticket's Roles'. The Retro reads
 * only lessons for everyone. A Ticket Run reads only lessons for its
 * Ticket's areas, or all areas.
 */
export function lessonReader(
  run: { readonly role: string; readonly reviewer?: boolean | undefined; readonly lens?: string | undefined },
  ticket?: { readonly roles: readonly string[]; readonly areas?: readonly string[] | undefined },
): LessonReader {
  const areas = ticket === undefined ? {} : { areas: ticket.areas ?? [] };
  if (run.role === PM_ROLE) return { audiences: ["pm"] };
  if (run.role === VERIFIER_ROLE) return { audiences: ["verifier"] };
  if (run.role === RETRO_ROLE) return { audiences: [] };
  if (run.reviewer === true) return { audiences: ["reviewer", run.role, ...(run.lens === undefined ? [] : [run.lens])], ...areas };
  return { audiences: [...new Set(["implementer", run.role, ...(ticket?.roles ?? [])])], ...areas };
}

/** Every lesson page in the Brain. A page that can't be read is left out; a Brain that can't be listed has none. */
export async function readBrainLessons(brain: Pick<BrainStore, "list" | "read">): Promise<BrainLesson[]> {
  try {
    const paths = (await brain.list(BRAIN_PATHS.lessons)).filter(isLessonPage);
    const pages = await Promise.all(paths.map(async (path) => [path, await brain.read(path)] as const));
    return pages.flatMap(([path, page]) => (page === undefined ? [] : [readLessonPage(path, page)]));
  } catch (error) {
    console.error("Foreman could not read the Brain's lessons", error);
    return [];
  }
}

/** The prompt with the Run's lessons at its end, or as it was when there are none. */
export function withLessons(prompt: string, lessons: readonly BrainLesson[]): string {
  if (lessons.length === 0) return prompt;
  return [
    prompt,
    "",
    "## Lessons from the Brain",
    "",
    "What earlier Orders taught the factory, picked for this Run. Follow each one where it applies.",
    ...lessons.flatMap((lesson) => ["", `### ${lesson.title}`, "", lesson.text]),
  ].join("\n");
}

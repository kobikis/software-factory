import { ALL_AREAS, EVERYONE, lessonTags, type LessonArea, type LessonAudience, type LessonTags } from "./lesson-tags.ts";

/**
 * Aimed lessons: each Brain lesson says who it's for (its audience) and which
 * areas of code it applies to, and each Run's prompt carries only its own.
 */

/** A lesson page as read from the Brain's `lessons/` folder. */
export interface BrainLesson {
  readonly path: string;
  readonly title: string;
  /** Markdown: the page below its title and front matter. */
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
  const text = body.replace(/^\s*#\s+.+\n*/, "").trim();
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

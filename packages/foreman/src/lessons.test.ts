import { describe, expect, it } from "vitest";
import { lessonReader, lessonRows, readLessonPage, selectLessons, withLessonCounts, type BrainLesson } from "./lessons.ts";

/** A lesson as read from the Brain, tagged as the test says; untagged fields read as everyone and all areas. `learnedAt: undefined` is undated. */
function lesson(title: string, fields: Omit<Partial<BrainLesson>, "learnedAt"> & { learnedAt?: string | undefined } = {}): BrainLesson {
  const { learnedAt = "2026-12-01T10:00:00.000Z", ...rest } = "learnedAt" in fields && fields.learnedAt === undefined ? { ...fields, learnedAt: "" } : fields;
  return {
    path: `lessons/2026-12-01-${title.toLowerCase().replace(/\W+/g, "-")}.md`,
    title,
    text: `${title}.`,
    audience: ["everyone"],
    areas: ["all"],
    recurrences: 0,
    ...(learnedAt !== "" && { learnedAt }),
    ...rest,
  };
}

const titles = (lessons: readonly BrainLesson[]) => lessons.map((picked) => picked.title);

describe("selectLessons: which Brain lessons a Run reads", () => {
  const backendOnly = lesson("Backend only", { audience: ["backend"] });
  const frontendReviewers = lesson("Frontend Reviewers", { audience: ["frontend", "reviewer"] });
  const pm = lesson("PM", { audience: ["pm"] });
  const security = lesson("Security Lens", { audience: ["security"] });
  const everyone = lesson("Everyone");
  const all = [backendOnly, frontendReviewers, pm, security, everyone];

  it.each([
    { run: "a backend Implementer", audiences: ["implementer", "backend"], expected: ["Backend only", "Everyone"] },
    { run: "a frontend Reviewer", audiences: ["reviewer", "frontend"], expected: ["Frontend Reviewers", "Everyone"] },
    { run: "a backend Reviewer", audiences: ["reviewer", "backend"], expected: ["Backend only", "Frontend Reviewers", "Everyone"] },
    { run: "the PM", audiences: ["pm"], expected: ["PM", "Everyone"] },
    { run: "a security Lens", audiences: ["reviewer", "security"], expected: ["Frontend Reviewers", "Security Lens", "Everyone"] },
    { run: "the Verifier", audiences: ["verifier"], expected: ["Everyone"] },
    { run: "the Retro", audiences: [], expected: ["Everyone"] },
  ])("$run reads the lessons for its audience and for everyone", ({ audiences, expected }) => {
    expect(titles(selectLessons(all, { audiences })).sort()).toEqual([...expected].sort());
  });

  const auth = lesson("Auth", { areas: ["auth"] });
  const authOrApi = lesson("Auth or API", { areas: ["auth", "api"] });
  const ui = lesson("UI", { areas: ["ui"] });
  const anywhere = lesson("Anywhere");
  const byArea = [auth, authOrApi, ui, anywhere];

  it.each([
    { ticket: "an auth Ticket", areas: ["auth"], expected: ["Auth", "Auth or API", "Anywhere"] },
    { ticket: "an API and UI Ticket", areas: ["api", "ui"], expected: ["Auth or API", "UI", "Anywhere"] },
    { ticket: "a Ticket with no areas", areas: [], expected: ["Anywhere"] },
    { ticket: "no Ticket (the PM, the Verifier)", areas: undefined, expected: ["Auth", "Auth or API", "UI", "Anywhere"] },
  ])("on $ticket, only lessons for its areas or all areas", ({ areas, expected }) => {
    expect(titles(selectLessons(byArea, { audiences: ["implementer"], ...(areas !== undefined && { areas }) })).sort()).toEqual([...expected].sort());
  });

  it("puts the most-recurring first, then the newest", () => {
    const lessons = [
      lesson("Old, never repeated", { learnedAt: "2026-10-01T10:00:00.000Z" }),
      lesson("New, never repeated", { learnedAt: "2026-12-01T10:00:00.000Z" }),
      lesson("Old, repeated twice", { learnedAt: "2026-09-01T10:00:00.000Z", recurrences: 2 }),
      lesson("Repeated once", { learnedAt: "2026-11-01T10:00:00.000Z", recurrences: 1 }),
      lesson("Undated", { learnedAt: undefined }),
    ];
    expect(titles(selectLessons(lessons, { audiences: [] }))).toEqual([
      "Old, repeated twice",
      "Repeated once",
      "New, never repeated",
      "Old, never repeated",
      "Undated",
    ]);
  });

  it("puts a lesson with an issue after the ones without, however often it recurred", () => {
    const issue = "https://github.com/kobikis/software-factory/issues/9";
    const lessons = [lesson("with-issue", { recurrences: 9, issue }), lesson("without", { recurrences: 0 })];

    expect(selectLessons(lessons, { audiences: ["pm"] }).map((picked) => picked.title)).toEqual(["without", "with-issue"]);
    expect(selectLessons(lessons, { audiences: ["pm"] }, 1).map((picked) => picked.title)).toEqual(["without"]);
  });

  it("gives a Run at most 12, dropping the least-recurring and oldest", () => {
    const lessons = Array.from({ length: 15 }, (_, n) =>
      lesson(`Lesson ${n + 1}`, { learnedAt: `2026-11-${String(n + 1).padStart(2, "0")}T10:00:00.000Z` }),
    );
    const picked = titles(selectLessons([...lessons, lesson("Repeated", { learnedAt: "2026-01-01T00:00:00.000Z", recurrences: 3 })], { audiences: [] }));
    expect(picked).toHaveLength(12);
    expect(picked[0]).toBe("Repeated");
    expect(picked.at(-1)).toBe("Lesson 5");
    expect(picked).not.toContain("Lesson 4");
  });
});

describe("readLessonPage: a lesson page's tags", () => {
  it("reads the audience, areas and recurrences from the front matter", () => {
    const page = [
      "---",
      "audience: implementer, backend",
      "areas: auth, api",
      "recurrences: 2",
      "---",
      "# Check the session before the handler",
      "",
      "- Learned: 2026-12-04T10:00:00.000Z via Slack",
      "",
      "Every handler checks the session first.",
      "",
    ].join("\n");
    expect(readLessonPage("lessons/2026-12-04-check-the-session.md", page)).toEqual({
      path: "lessons/2026-12-04-check-the-session.md",
      title: "Check the session before the handler",
      text: "Every handler checks the session first.",
      audience: ["implementer", "backend"],
      areas: ["auth", "api"],
      recurrences: 2,
      learnedAt: "2026-12-04T10:00:00.000Z",
    });
  });

  it("reads a lesson from before tags as for everyone, all areas, never repeated", () => {
    const page = "# Ask about feature flags\n\n- Learned: 2026-11-02T09:00:00.000Z via the UI\n\nTwo Orders stalled on it.\n";
    expect(readLessonPage("lessons/2026-11-02-ask-about-feature-flags.md", page)).toMatchObject({
      title: "Ask about feature flags",
      audience: ["everyone"],
      areas: ["all"],
      recurrences: 0,
      learnedAt: "2026-11-02T09:00:00.000Z",
    });
  });

  it("drops tags it doesn't know rather than the lesson, and falls back to everyone", () => {
    const page = "---\naudience: wizards\nareas: moon, ui\nrecurrences: lots\n---\n# Odd tags\n\nText.\n";
    expect(readLessonPage("lessons/2026-11-02-odd.md", page)).toMatchObject({ audience: ["everyone"], areas: ["ui"], recurrences: 0 });
  });
});

describe("lessonReader: who each Run is, as lessons are aimed", () => {
  const ticket = { roles: ["backend", "data"], areas: ["auth"] };
  it.each([
    { run: "a PM Run", role: "pm", view: {}, on: undefined, expected: { audiences: ["pm"] } },
    { run: "the Verifier", role: "verifier", view: {}, on: undefined, expected: { audiences: ["verifier"] } },
    { run: "the Retro", role: "retro", view: {}, on: undefined, expected: { audiences: [] } },
    { run: "Onboarding", role: "devops", view: {}, on: undefined, expected: { audiences: ["implementer", "devops"] } },
    { run: "a Ticket's Implementer", role: "backend", view: {}, on: ticket, expected: { audiences: ["implementer", "backend", "data"], areas: ["auth"] } },
    { run: "a Role Reviewer", role: "data", view: { reviewer: true }, on: ticket, expected: { audiences: ["reviewer", "data"], areas: ["auth"] } },
    { run: "a Lens", role: "backend", view: { reviewer: true, lens: "security" }, on: ticket, expected: { audiences: ["reviewer", "backend", "security"], areas: ["auth"] } },
    { run: "a Run on a Ticket with no areas", role: "frontend", view: {}, on: { roles: ["frontend"] }, expected: { audiences: ["implementer", "frontend"], areas: [] } },
  ])("$run", ({ role, view, on, expected }) => {
    expect(lessonReader({ role, ...view }, on)).toEqual(expected);
  });
});

describe("a lesson's issue in the factory's own repo", () => {
  const PATH = "lessons/2026-12-01-ask-again.md";
  const URL = "https://github.com/kobikis/software-factory/issues/9";
  const PAGE = "---\naudience: pm\nareas: all\nrecurrences: 1\n---\n# Ask again\n\nAlways.\n";

  it("is kept in the front matter, through later counts too, and shown to the owner as a link", () => {
    const marked = withLessonCounts(PATH, withLessonCounts(PATH, PAGE, { issue: URL }), { recurred: true });

    expect(marked).toBe(PAGE.replace("recurrences: 1\n", `recurrences: 2\nissue: ${URL}\n`));
    const read = readLessonPage(PATH, marked);
    expect(read.issue).toBe(URL);
    expect(lessonRows(read).at(-1)).toEqual({ label: "Issue", value: URL, href: URL });
    expect(lessonRows(readLessonPage(PATH, PAGE)).map((row) => row.label)).not.toContain("Issue");
  });

  it("is a link only when it is a web address", () => {
    expect(lessonRows({ ...readLessonPage(PATH, PAGE), issue: "javascript:alert(1)" }).at(-1)).toEqual({ label: "Issue", value: "javascript:alert(1)" });
  });
});

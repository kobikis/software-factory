import { BRAIN_PATHS, BRAIN_SKELETON, isBrainPagePath } from "./brain.ts";
import { isBeforeDossier, repoOutcomeLines, repoPagePath, withDossierSection } from "./dossier.ts";
import type { ApprovableBrainProposal, BrainChangeDiff, BrainChangeItem, InboxItem, NewInboxItem } from "./inbox.ts";
import { brainChangeDestination, isAimedLesson } from "./inbox-view.ts";
import { lessonTags, lessonTagsText, parseLessonTags, proposedLessonTags } from "./lesson-tags.ts";
import type { FactoryIssues } from "./factory-issues.ts";
import { retirementRefusal } from "./lesson-retirement.ts";
import { isLessonId, lessonFrontMatter, lessonPagePath, readLessonPage, withLessonCounts, withLessonIndexEntry, withoutLessonIndexEntry } from "./lessons.ts";
import { lineDiff } from "./line-diff.ts";
import { ORIGIN_NAMES, type ConversationMessage, type DossierSection, type OrderView, type RunView, type Surface } from "./orders.ts";
import type { BrainChange, BrainPage, BrainProposal, BrainStore } from "./ports/index.ts";
import { errorText, listed } from "./text.ts";

/**
 * How agents' Brain proposals become Brain commits (ADR-0003). Agents never
 * write the Brain: they propose, and only the Foreman commits. A Dossier
 * section is mechanical, so it is committed at once. A new decision, a
 * preference change or a lesson waits in the Inbox for the owner. A closed
 * Dossier never changes: an edit to one becomes a correction, a new decision
 * that links back to it.
 */

/** Marks a closed Dossier. The Foreman writes it when it closes one; proposed text can't contain it. */
const CLOSED_MARK = "<!-- software-factory: dossier closed -->";

const TITLE_LIMIT = 100;

/** True if the page is a Dossier that has been closed. */
export function isDossierClosed(content: string | undefined): boolean {
  return content !== undefined && content.includes(CLOSED_MARK);
}

/**
 * The closed form of a Dossier: a final section saying how the Order ended
 * (and, for a multi-repo Order, how each repo ended), and the closed mark.
 */
export function closeDossier(content: string, outcome: string, at: string, repoLines: readonly string[] = []): string {
  if (isDossierClosed(content)) return content;
  const repos = repoLines.length > 0 ? `${repoLines.join("\n")}\n\n` : "";
  return `${content.trimEnd()}\n\n## Closed\n\n${outcome} ${at}.\n\n${repos}${CLOSED_MARK}\n`;
}

function isDossierPage(path: string): boolean {
  return path.startsWith(`${BRAIN_PATHS.dossiers}/`) && path !== `${BRAIN_PATHS.dossiers}/index.md`;
}

/**
 * The Brain as the Foreman writes it: every commit that would change a closed
 * Dossier is refused, so no code path can edit one; and so is every commit
 * that would write the Skill Library, which only the owner changes, through
 * the Skill Library itself (ADR-0004), never through an agent's change.
 */
export function guardForemanWrites(store: BrainStore): BrainStore {
  return {
    read: (path) => store.read(path),
    list: (dir) => store.list(dir),
    readFile: (path) => store.readFile(path),
    listFiles: (dir) => store.listFiles(dir),
    executableFiles: (dir) => store.executableFiles(dir),
    async commit(change: BrainChange) {
      const library = [...change.pages, ...(change.files ?? []), ...(change.remove ?? []).map((path) => ({ path }))].find((page) =>
        page.path.startsWith(`${BRAIN_PATHS.skills}/`),
      );
      if (library !== undefined) {
        throw new Error(`${library.path} is in the Skill Library, which only the owner changes, from Factory settings.`);
      }
      for (const page of change.pages) {
        if (!isDossierPage(page.path)) continue;
        const existing = await store.read(page.path);
        if (isDossierClosed(existing) && existing !== page.content) {
          throw new Error(`The Dossier ${page.path} is closed and never changes; record a correction as a new decision.`);
        }
      }
      await store.commit(change);
    },
  };
}

/** Reads an agent's proposal, which nothing about is trusted. */
export function parseBrainProposal(value: unknown): { ok: true; proposal: BrainProposal } | { ok: false; error: string } {
  if (typeof value !== "object" || value === null) return { ok: false, error: "a proposal must be an object" };
  const fields = value as Record<string, unknown>;
  const text = typeof fields.text === "string" ? fields.text.replaceAll(CLOSED_MARK, "").trim() : "";
  if (text === "") return { ok: false, error: "a proposal needs some text" };
  const line = (name: string): string | undefined => {
    const field = fields[name];
    return typeof field === "string" && field.trim() !== "" ? field.replace(/\s+/g, " ").trim() : undefined;
  };
  const path = (name: string): string | undefined | false => {
    const field = fields[name];
    if (field === undefined) return undefined;
    return isBrainPagePath(field) ? (field as string) : false;
  };

  switch (fields.kind) {
    case "dossier": {
      const heading = line("heading");
      const dossier = path("dossier");
      if (!heading) return { ok: false, error: "a Dossier section needs a heading" };
      if (dossier === false || (dossier !== undefined && !isDossierPage(dossier))) {
        return { ok: false, error: "the Dossier must be a page under dossiers/" };
      }
      return { ok: true, proposal: { kind: "dossier", heading, text, ...(dossier && { dossier }) } };
    }
    case "decision": {
      const title = line("title");
      const corrects = path("corrects");
      if (!title) return { ok: false, error: "a decision needs a title" };
      if (corrects === false) return { ok: false, error: "a correction must name a Brain page" };
      const repos = fields.repos;
      if (repos === undefined) return { ok: true, proposal: { kind: "decision", title, text, ...(corrects && { corrects }) } };
      if (!Array.isArray(repos) || repos.length > 20 || !repos.every((repo) => typeof repo === "string" && isRepoName(repo))) {
        return { ok: false, error: 'a decision\'s "repos" is a list of Target Repos, like ["owner/api", "owner/web"]' };
      }
      const named = [...new Set(repos as string[])];
      if (named.length < 2) return { ok: false, error: 'a decision\'s "repos" names two or more repos whose contract it is about' };
      return { ok: true, proposal: { kind: "decision", title, text, ...(corrects && { corrects }), repos: named } };
    }
    case "preference":
      return { ok: true, proposal: { kind: "preference", text: text.replace(/\s+/g, " ") } };
    case "lesson": {
      if (fields.repeats !== undefined) {
        if ((fields.scope ?? "factory") !== "factory") return { ok: false, error: "only a Brain lesson can be repeated" };
        if (!isLessonId(fields.repeats)) return { ok: false, error: '"repeats" names a lesson by its id, as the Retro prompt lists them' };
        // Its title is the repeated lesson's, filled in from the Brain.
        return { ok: true, proposal: { kind: "lesson", title: line("title") ?? fields.repeats, text, repeats: fields.repeats } };
      }
      if (fields.retires !== undefined) {
        if ((fields.scope ?? "factory") !== "factory") return { ok: false, error: "only a Brain lesson can be retired" };
        if (!isLessonId(fields.retires)) return { ok: false, error: '"retires" names a lesson by its id, as the Retro prompt lists them' };
        // Its title is the retired lesson's, filled in from the Brain.
        return { ok: true, proposal: { kind: "lesson", title: line("title") ?? fields.retires, text, retires: fields.retires } };
      }
      const title = line("title");
      if (!title) return { ok: false, error: "a lesson needs a title" };
      const scope = fields.scope ?? "factory";
      if (scope !== "factory" && scope !== "repo") return { ok: false, error: 'a lesson\'s scope must be "factory" or "repo"' };
      if (scope === "factory") {
        if (fields.path !== undefined) return { ok: false, error: "only a repo lesson names a file in the repo" };
        if (fields.repo !== undefined) return { ok: false, error: "only a repo lesson names a repo" };
        const { tags, unknown } = proposedLessonTags(fields);
        return { ok: true, proposal: { kind: "lesson", title, text, ...tags, ...(unknown && { unknownTags: unknown }) } };
      }
      if (fields.path !== undefined && !isRepoMarkdownPath(fields.path)) {
        return { ok: false, error: "a repo lesson's path must be a markdown file in the repo, like CODING_STANDARDS.md" };
      }
      if (fields.repo !== undefined && !(typeof fields.repo === "string" && isRepoName(fields.repo))) {
        return { ok: false, error: 'a repo lesson\'s "repo" is one of the Order\'s Target Repos, like "owner/name"' };
      }
      const repoPath = fields.path as string | undefined;
      const repo = fields.repo as string | undefined;
      return { ok: true, proposal: { kind: "lesson", title, text, scope, ...(repoPath !== undefined && { path: repoPath }), ...(repo !== undefined && { repo }) } };
    }
    case "factory-issue": {
      const title = line("title");
      if (!title) return { ok: false, error: "an issue needs a title" };
      if (fields.lesson !== undefined && !isLessonId(fields.lesson)) return { ok: false, error: 'an issue\'s "lesson" names a lesson by its id, as the Retro prompt lists them' };
      return { ok: true, proposal: { kind: "factory-issue", title, text, ...(fields.lesson !== undefined && { lesson: fields.lesson }) } };
    }
    default:
      return { ok: false, error: `there is no kind of Brain change called ${JSON.stringify(fields.kind)}` };
  }
}

export interface BrainChangesDeps {
  /** The Brain as the Foreman writes it, with closed Dossiers guarded. */
  readonly brain: BrainStore;
  readonly now: () => string;
  readonly orders: () => Iterable<OrderView>;
  readonly post: (order: OrderView, message: Omit<ConversationMessage, "id" | "at">) => Promise<OrderView>;
  readonly openInboxItem: (fields: NewInboxItem) => Promise<void>;
  /** The open Inbox items and the recently resolved ones, which count towards what one Order's Retro may propose. */
  readonly inboxItems: () => readonly InboxItem[];
  /** Makes an issue for the factory's own repo safe to post, or refuses it. */
  readonly prepareIssue: FactoryIssues["prepare"];
  /** Keeps a section proposed before the Order's Dossier is written, which then starts with it. */
  readonly keepForDossier: (orderId: string, section: DossierSection) => void;
}

export interface BrainChanges {
  /** A Run proposed a Brain change: commit it, queue it for the owner, or refuse it and say why. */
  propose(order: OrderView, run: RunView, proposal: unknown): Promise<void>;
  /** The owner approved the item: commit what it proposes. Throws if the Brain can't be written. */
  commitApproved(item: BrainChangeItem, approval: { readonly at: string; readonly from: Surface }): Promise<void>;
  /** The Order ended: its Dossier, if it has one, is closed for good. */
  closeDossierOf(order: OrderView, outcome: string): Promise<void>;
  /** A proposal the Foreman made itself (a Diff check rule) waits in the Inbox as it is, with the change approving would make. */
  queueFromFactory(order: OrderView, run: RunView, proposal: ApprovableBrainProposal, diff: BrainChangeDiff): Promise<void>;
  /** A Diff check rule enforcing the lesson went to the Target Repo: the lesson says it is enforced there, by `rule` (`pattern <name>` or a lowered limit). Throws if the Brain can't be written. */
  markEnforced(lessonId: string, targetRepo: string, rule: string): Promise<void>;
  /** The lesson has an issue in the factory's own repo now, at `url`. One no longer in the Brain has nothing to mark. Throws if the Brain can't be written. */
  markIssue(lessonId: string, url: string): Promise<void>;
}

export function createBrainChanges(deps: BrainChangesDeps): BrainChanges {
  const { brain } = deps;

  async function refuse(order: OrderView, run: RunView, reason: string): Promise<void> {
    await deps.post(order, { author: "Factory", text: `Ignored a Brain change from the ${run.role.toUpperCase()} Run: ${reason}.` });
  }

  async function queue(order: OrderView, run: RunView, proposal: ApprovableBrainProposal, diff?: BrainChangeDiff): Promise<void> {
    await deps.openInboxItem({
      kind: "BrainChange",
      orderId: order.id,
      title: itemTitle(proposal, order),
      proposal,
      proposedBy: { runId: run.id, role: run.role },
      ...(proposal.kind !== "factory-issue" && { diff: diff ?? (await diffOf(proposal)) }),
    });
  }

  /**
   * What approving would change, for the owner to see first: the preferences
   * page as it is now (read through the Brain) against it with the new line,
   * a repeated lesson's page against it with one more recurrence, a lesson to
   * retire with all of its text removed; a decision or new lesson is a new
   * page, so all of its text is added.
   */
  async function diffOf(proposal: Exclude<ApprovableBrainProposal, { kind: "factory-issue" }>): Promise<BrainChangeDiff> {
    const path = brainChangeDestination(proposal);
    if (proposal.kind === "lesson" && proposal.repeats !== undefined) {
      const before = (await brain.read(path)) ?? "";
      return { path, lines: lineDiff(before, withLessonCounts(path, before, { recurred: true })) };
    }
    if (proposal.kind === "lesson" && proposal.retires !== undefined) return { path, lines: lineDiff(await brain.read(path), "") };
    if (proposal.kind === "preference") {
      const before = (await brain.read(BRAIN_PATHS.preferences)) ?? skeletonOf(BRAIN_PATHS.preferences);
      const after = await withEntry(BRAIN_PATHS.preferences, `- ${proposal.text}`);
      return { path, lines: lineDiff(before, after.content) };
    }
    const page = isRepoLesson(proposal) ? proposal.text : `# ${proposal.title}\n\n${proposal.text}`;
    return { path, lines: lineDiff(undefined, page) };
  }

  async function addDossierSection(order: OrderView, run: RunView, proposal: Extract<BrainProposal, { kind: "dossier" }>) {
    const path = proposal.dossier ?? order.dossier;
    if (path === undefined) {
      if (!isBeforeDossier(order)) return refuse(order, run, "the Order has no Dossier");
      deps.keepForDossier(order.id, { heading: proposal.heading, text: proposal.text });
      return;
    }
    const page = await brain.read(path);
    if (page === undefined) return refuse(order, run, `there is no Dossier at ${path}`);
    const about = dossierSubject(page, path);
    if (isDossierClosed(page)) {
      return queue(order, run, {
        kind: "decision",
        title: `Correction to the Dossier for ${about}: ${proposal.heading}`,
        text: proposal.text,
        corrects: path,
      });
    }
    try {
      await brain.commit({
        message: `Add "${proposal.heading}" to the Dossier for "${about}"`,
        pages: [{ path, content: withDossierSection(page, proposal) }],
      });
    } catch (error) {
      await deps.post(order, { author: "Factory", text: `Couldn't add "${proposal.heading}" to the Dossier: ${errorText(error)}` });
    }
  }

  async function pagesFor(item: BrainChangeItem, approval: { at: string; from: Surface }): Promise<BrainChange> {
    const { proposal } = item;
    const order = [...deps.orders()].find((candidate) => candidate.id === item.orderId);
    switch (proposal.kind) {
      case "factory-issue":
        throw new Error("an issue goes to the factory's own repo, not the Brain");
      case "decision": {
        const pages = await brain.list(BRAIN_PATHS.decisions);
        const last = Math.max(0, ...pages.map((path) => Number(/^decisions\/(\d{4})-/.exec(path)?.[1] ?? 0)));
        const number = String(last + 1).padStart(4, "0");
        const file = `${number}-${slug(proposal.title)}.md`;
        const path = `${BRAIN_PATHS.decisions}/${file}`;
        const page = [
          `# ${number}. ${proposal.title}`,
          "",
          `- Accepted: ${approval.at} via ${ORIGIN_NAMES[approval.from]}`,
          ...(order ? [`- Order: ${orderLink(order, path)}`] : []),
          ...(proposal.corrects ? [`- Corrects: [${proposal.corrects}](${relative(path, proposal.corrects)})`] : []),
          ...(proposal.repos ? [`- Repos: ${proposal.repos.map((repo) => `[${repo}](${relative(path, repoPagePath(repo))})`).join(", ")}`] : []),
          `- Proposed by: the ${item.proposedBy.role.toUpperCase()} Run ${item.proposedBy.runId}`,
          "",
          proposal.text,
          "",
        ].join("\n");
        const index = await withEntry(`${BRAIN_PATHS.decisions}/index.md`, `- [${number}. ${proposal.title}](${file})`);
        return {
          message: `Record decision ${number}: ${proposal.title}`,
          pages: [{ path, content: page }, index],
        };
      }
      case "preference":
        return {
          message: `Add a preference: ${truncate(proposal.text, 60)}`,
          pages: [await withEntry(BRAIN_PATHS.preferences, `- ${proposal.text}`)],
        };
      case "lesson": {
        if (proposal.repeats !== undefined) return countPagesFor(proposal.repeats, { recurred: true }, `Count a repeat of the lesson: ${proposal.title}`);
        if (proposal.retires !== undefined) {
          const path = lessonPagePath(proposal.retires);
          if (!(await hasLesson(proposal.retires))) throw new Error(`the Brain no longer has the lesson ${proposal.retires}, so there is nothing to retire; reject this proposal`);
          const indexPath = `${BRAIN_PATHS.lessons}/index.md`;
          const index = (await brain.read(indexPath)) ?? skeletonOf(indexPath);
          return { message: `Retire a lesson: ${proposal.title}`, pages: [{ path: indexPath, content: withoutLessonIndexEntry(index, path) }], remove: [path] };
        }
        const date = approval.at.slice(0, 10);
        const existing = new Set(await brain.list(BRAIN_PATHS.lessons));
        let file = `${date}-${slug(proposal.title)}.md`;
        for (let n = 2; existing.has(`${BRAIN_PATHS.lessons}/${file}`); n++) file = `${date}-${slug(proposal.title)}-${n}.md`;
        const path = `${BRAIN_PATHS.lessons}/${file}`;
        const tags = lessonTags(proposal);
        const page = [
          `${lessonFrontMatter(tags)}# ${proposal.title}`,
          "",
          `- Learned: ${approval.at} via ${ORIGIN_NAMES[approval.from]}`,
          ...(order ? [`- Order: ${orderLink(order, path)}`] : []),
          "",
          proposal.text,
          "",
        ].join("\n");
        const index = await withEntry(`${BRAIN_PATHS.lessons}/index.md`, `- [${date} ${proposal.title}](${file}) · ${lessonTagsText(tags)}`);
        return { message: `Record a lesson: ${proposal.title}`, pages: [{ path, content: page }, index] };
      }
    }
  }

  /** True if the Brain has a lesson with exactly this id: listed, as a Mac's file system finds a page in any letter case. */
  async function hasLesson(id: string): Promise<boolean> {
    return (await brain.list(BRAIN_PATHS.lessons)).includes(lessonPagePath(id));
  }

  /** A lesson's page with its counts changed, and the lessons index saying so. Throws if the Brain has no such lesson. */
  async function countPagesFor(id: string, change: Parameters<typeof withLessonCounts>[2], message: string): Promise<BrainChange> {
    const path = lessonPagePath(id);
    const page = await brain.read(path);
    if (page === undefined) throw new Error(`the Brain no longer has the lesson ${id}`);
    const content = withLessonCounts(path, page, change);
    const indexPath = `${BRAIN_PATHS.lessons}/index.md`;
    const index = (await brain.read(indexPath)) ?? skeletonOf(indexPath);
    return { message, pages: [{ path, content }, { path: indexPath, content: withLessonIndexEntry(index, path, content) }] };
  }

  /** The page with one more list line at its end. A missing page starts from its skeleton. */
  async function withEntry(path: string, entry: string): Promise<BrainPage> {
    const page = (await brain.read(path)) ?? skeletonOf(path);
    return { path, content: `${page.trimEnd()}\n${page.trimEnd().split("\n").at(-1)?.startsWith("- ") ? "" : "\n"}${entry}\n` };
  }

  return {
    async propose(order, run, raw) {
      const parsed = parseBrainProposal(raw);
      if (!parsed.ok) return refuse(order, run, parsed.error);
      const { proposal } = parsed;
      if (proposal.kind === "dossier") return addDossierSection(order, run, proposal);
      if (proposal.kind === "factory-issue") {
        const prepared = await deps.prepareIssue(order, run, proposal);
        return prepared.ok ? queue(order, run, prepared.proposal) : refuse(order, run, prepared.error);
      }
      const outside = reposOutside(order, proposal);
      if (outside !== undefined) return refuse(order, run, outside);
      if (proposal.kind === "decision" && proposal.corrects && (await brain.read(proposal.corrects)) === undefined) {
        return refuse(order, run, `the page it corrects, ${proposal.corrects}, isn't in the Brain`);
      }
      if (proposal.kind === "lesson" && proposal.repeats !== undefined) {
        const path = lessonPagePath(proposal.repeats);
        const page = await brain.read(path);
        if (page === undefined) return refuse(order, run, `the Brain has no lesson ${proposal.repeats}`);
        return queue(order, run, { ...proposal, title: readLessonPage(path, page).title });
      }
      if (proposal.kind === "lesson" && proposal.retires !== undefined) {
        const refused = retirementRefusal(proposal.retires, order, run, deps.inboxItems());
        if (refused !== undefined) return refuse(order, run, refused);
        const path = lessonPagePath(proposal.retires);
        const page = (await hasLesson(proposal.retires)) ? await brain.read(path) : undefined;
        if (page === undefined) return refuse(order, run, `the Brain has no lesson ${proposal.retires}`);
        return queue(order, run, { ...proposal, title: readLessonPage(path, page).title });
      }
      return queue(order, run, withoutOwnRepo(order, proposal));
    },

    async commitApproved(item, approval) {
      await brain.commit(await pagesFor(item, approval));
    },

    queueFromFactory: (order, run, proposal, diff) => queue(order, run, proposal, diff),

    async markEnforced(id, targetRepo, rule) {
      await brain.commit(await countPagesFor(id, { enforcedIn: { targetRepo, rule } }, `Mark a lesson enforced by the Diff check of ${targetRepo}: ${id}`));
    },

    async markIssue(id, url) {
      if (!(await hasLesson(id))) return;
      await brain.commit(await countPagesFor(id, { issue: url }, `Mark a lesson with its issue in the factory's own repo: ${id}`));
    },

    async closeDossierOf(order, outcome) {
      if (order.dossier === undefined) return;
      try {
        const page = await brain.read(order.dossier);
        if (page === undefined || isDossierClosed(page)) return;
        await brain.commit({
          message: `Close the Dossier for "${dossierSubject(page, order.dossier)}": ${outcome}`,
          pages: [{ path: order.dossier, content: closeDossier(page, outcome, deps.now(), repoOutcomeLines(order)) }],
        });
      } catch (error) {
        console.error(`Foreman could not close the Dossier ${order.dossier}`, error);
      }
    },
  };
}

/** A Brain page as the Brain starts, before anything is written to it. */
function skeletonOf(path: string): string {
  return BRAIN_SKELETON.find((candidate) => candidate.path === path)?.content ?? "";
}

/**
 * The item as the owner approves it: a Brain lesson with the audience and
 * areas they set in its place (either left out keeps the proposal's). Any
 * other proposal is unchanged. Refused if the edit names a tag the factory
 * doesn't have.
 */
export function withLessonEdit(
  item: BrainChangeItem,
  edit: { readonly audience?: unknown; readonly areas?: unknown },
): { ok: true; item: BrainChangeItem } | { ok: false; error: string } {
  const { proposal } = item;
  if (!isAimedLesson(proposal) || (edit.audience === undefined && edit.areas === undefined)) return { ok: true, item };
  const tags = parseLessonTags({ audience: edit.audience ?? proposal.audience, areas: edit.areas ?? proposal.areas });
  if (!tags.ok) return tags;
  return { ok: true, item: { ...item, proposal: { ...proposal, ...tags.tags } } };
}

/** A relative path to a markdown file inside a repo, outside its .git folder. */
export function isRepoMarkdownPath(path: unknown): path is string {
  if (typeof path !== "string" || !path.endsWith(".md") || path.length > 200) return false;
  return path
    .split("/")
    .every((segment) => /^[\w.-]+$/.test(segment) && segment !== "." && segment !== ".." && segment !== ".git");
}

/** True for a lesson about the Order's Target Repo alone: it lands as a pull request there, not in the Brain. */
export function isRepoLesson(
  proposal: ApprovableBrainProposal,
): proposal is Extract<ApprovableBrainProposal, { kind: "lesson" }> {
  return proposal.kind === "lesson" && proposal.scope === "repo";
}

/** A Target Repo as a lesson or decision names it: `owner/name`, or a Local repo's `local/…`. */
function isRepoName(value: string): boolean {
  return value.length <= 200 && /^[\w.-]+\/[\w./-]+$/.test(value) && !value.includes("..");
}

/**
 * Why the proposal can't be filed against the repos it names, if it can't:
 * a repo lesson goes to one of the Order's Target Repos (a multi-repo
 * Order's must say which), and a decision's repos are all the Order's.
 */
function reposOutside(order: OrderView, proposal: ApprovableBrainProposal): string | undefined {
  const repos = listed(order.targetRepos);
  const named = proposal.kind === "lesson" ? (proposal.repo === undefined ? [] : [proposal.repo]) : proposal.kind === "decision" ? (proposal.repos ?? []) : [];
  const stranger = named.find((repo) => !order.targetRepos.includes(repo));
  if (stranger !== undefined) return `the ${proposal.kind} names ${stranger}, which isn't one of the Order's Target Repos (${repos})`;
  const multiRepo = order.targetRepos.length > 1;
  if (proposal.kind === "lesson" && proposal.scope === "repo" && proposal.enforces === undefined && proposal.repo === undefined && multiRepo) {
    return `a repo lesson of a multi-repo Order must name its "repo", one of ${repos}`;
  }
  return undefined;
}

/** A one-repo Order's repo lesson keeps the shape it always had: its repo goes without saying. */
function withoutOwnRepo(order: OrderView, proposal: ApprovableBrainProposal): ApprovableBrainProposal {
  if (proposal.kind !== "lesson" || proposal.repo === undefined || order.targetRepos.length > 1) return proposal;
  const { repo: _repo, ...rest } = proposal;
  return rest;
}

/** The Target Repo a repo lesson goes to: the one it names, else the Order's (first) repo. */
export function lessonRepo(proposal: { readonly repo?: string }, order: Pick<OrderView, "targetRepo">): string {
  return proposal.repo ?? order.targetRepo;
}

/** One line saying what the owner is asked to approve. */
function itemTitle(proposal: ApprovableBrainProposal, order: OrderView): string {
  switch (proposal.kind) {
    case "factory-issue":
      return truncate(`Approve an issue in ${proposal.repo}: ${proposal.title}`, TITLE_LIMIT);
    case "decision":
      return truncate(`Approve a new ${proposal.repos ? "cross-repo " : ""}decision: ${proposal.title}`, TITLE_LIMIT);
    case "preference":
      return truncate(`Approve a preference change: ${proposal.text}`, TITLE_LIMIT);
    case "lesson":
      if (proposal.repeats !== undefined) return truncate(`Approve a repeat of the lesson: ${proposal.title}`, TITLE_LIMIT);
      if (proposal.retires !== undefined) return truncate(`Approve retiring the lesson: ${proposal.title}`, TITLE_LIMIT);
      if (proposal.enforces !== undefined) return truncate(`Approve a Diff check rule for ${lessonRepo(proposal, order)}: ${proposal.title}`, TITLE_LIMIT);
      return truncate(`Approve a lesson${proposal.scope === "repo" ? ` for ${lessonRepo(proposal, order)}` : ""}: ${proposal.title}`, TITLE_LIMIT);
  }
}

/** What a Dossier is about: its Order's request, from its heading. */
function dossierSubject(page: string, path: string): string {
  return /^# Dossier: (.+)$/m.exec(page)?.[1]?.trim() ?? path;
}

function orderLink(order: OrderView, from: string): string {
  return order.dossier ? `[${order.request}](${relative(from, order.dossier)})` : order.request;
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 48)
      .replace(/^-+|-+$/g, "") || "untitled"
  );
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/** A relative link from the page at `from` to the page at `to`, both Brain paths. */
function relative(from: string, to: string): string {
  return `${"../".repeat(from.split("/").length - 1)}${to}`;
}


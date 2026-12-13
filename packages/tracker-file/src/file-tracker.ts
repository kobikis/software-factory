import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  NewPullRequest,
  NewTicket,
  PullRequest,
  Ticket,
  TicketComment,
  TicketFilter,
  TicketState,
  Tracker,
} from "@software-factory/foreman";
import { crossRepoTicket } from "@software-factory/foreman";

export interface FileTrackerOptions {
  /**
   * The Local repo's own folder in the factory's data folder. Tickets are
   * `issues/<NN>-<slug>.md` in it; delivered "pull requests" are in `pull-requests.json`.
   */
  readonly dir: string;
  /**
   * The Order's other Local repos' trackers, for a blocker written
   * `local/name#n` (multi-repo Orders). Without it such a blocker is unknown.
   */
  readonly repos?: (repo: string) => Tracker | undefined;
}

/** The author of every comment: only the factory writes to this tracker. */
const AUTHOR = "factory";
const FILE_NAME = /^(\d+)-[^/]*\.md$/;

/**
 * Lines that frame a Ticket's body and comments. A line of content that
 * starts like one gets a backslash in front, and loses it again when read,
 * so any text survives the round trip.
 */
const MARK = "<!-- sf:";
const BODY = `${MARK}body -->`;
const END_BODY = `${MARK}end-body -->`;
const END_COMMENT = `${MARK}end-comment -->`;
const COMMENT = /^<!-- sf:comment (.*) -->$/;

interface StoredTicket {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
  readonly blockedBy: readonly string[];
  readonly state: TicketState;
  readonly comments: readonly TicketComment[];
}

/**
 * A Local repo's Tickets as Markdown files, one per Ticket, in Matt Pocock's
 * local-markdown format (`issues/<NN>-<slug>.md`, with `Status:`, `Labels:`
 * and `Blocked by:` lines up top and a `## Comments` section at the bottom),
 * so the owner can read them in any editor. Every call reads the files
 * afresh, so the Tickets outlive a restart and nothing is cached. Writes are
 * whole-file renames, made one at a time.
 */
export class FileTracker implements Tracker {
  readonly #dir: string;
  readonly #repos: FileTrackerOptions["repos"];
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: FileTrackerOptions) {
    this.#dir = options.dir;
    this.#repos = options.repos;
  }

  get #issues(): string {
    return join(this.#dir, "issues");
  }

  createTicket(input: NewTicket): Promise<Ticket> {
    return this.#serially(async () => {
      const tickets = await this.#readAll();
      for (const blockerId of input.blockedBy ?? []) await this.#requireBlocker(tickets, blockerId);
      const id = String(Math.max(0, ...[...tickets.keys()].map(Number)) + 1);
      const stored: StoredTicket = {
        id,
        title: input.title.replace(/\s*\n\s*/g, " "),
        body: input.body,
        labels: [...new Set(input.labels ?? [])],
        blockedBy: [...new Set(input.blockedBy ?? [])],
        state: "open",
        comments: [],
      };
      await this.#write(stored, fileName(stored));
      return this.#ticket(stored, fileName(stored));
    });
  }

  async getTicket(id: string): Promise<Ticket | undefined> {
    const found = (await this.#readAll()).get(id);
    return found && this.#ticket(found.ticket, found.file);
  }

  async listTickets(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    const tickets = await this.#readAll();
    return [...tickets.values()]
      .filter(({ ticket }) => matches(ticket, filter))
      .map(({ ticket, file }) => this.#ticket(ticket, file));
  }

  async frontier(filter: TicketFilter = {}): Promise<readonly Ticket[]> {
    const tickets = await this.#readAll();
    const frontier: Ticket[] = [];
    for (const { ticket, file } of tickets.values()) {
      if (!matches(ticket, { ...filter, state: "open" })) continue;
      const states = await Promise.all(ticket.blockedBy.map(async (blockerId) => (await this.#blocker(tickets, blockerId))?.state));
      if (states.every((state) => state === "closed")) frontier.push(this.#ticket(ticket, file));
    }
    return frontier;
  }

  addLabels(id: string, labels: readonly string[]): Promise<void> {
    return this.#change(id, (ticket) => ({ ...ticket, labels: [...new Set([...ticket.labels, ...labels])] }));
  }

  removeLabels(id: string, labels: readonly string[]): Promise<void> {
    return this.#change(id, (ticket) => ({ ...ticket, labels: ticket.labels.filter((label) => !labels.includes(label)) }));
  }

  addBlocker(id: string, blockerId: string): Promise<void> {
    return this.#change(id, async (ticket, tickets) => {
      await this.#requireBlocker(tickets, blockerId);
      return ticket.blockedBy.includes(blockerId) ? ticket : { ...ticket, blockedBy: [...ticket.blockedBy, blockerId] };
    });
  }

  comment(id: string, body: string): Promise<void> {
    return this.#change(id, (ticket) => ({ ...ticket, comments: [...ticket.comments, { author: AUTHOR, body }] }));
  }

  async listComments(id: string): Promise<readonly TicketComment[]> {
    return require(await this.#readAll(), id).ticket.comments.map((comment) => ({ ...comment }));
  }

  closeTicket(id: string): Promise<void> {
    return this.#change(id, (ticket) => ({ ...ticket, state: "closed" }));
  }

  /** Records a "pull request" from `head` into `base`: for a Local repo, a delivered branch. One per branch pair. */
  openPullRequest(input: NewPullRequest): Promise<PullRequest> {
    return this.#serially(async () => {
      const file = join(this.#dir, "pull-requests.json");
      const pullRequests = await readJson<PullRequest[]>(file, []);
      const existing = pullRequests.find((pr) => pr.head === input.head && pr.base === input.base);
      if (existing) return existing;
      const id = String(pullRequests.length + 1);
      const pullRequest: PullRequest = {
        id,
        url: `${pathToFileURL(file).href}#${id}`,
        head: input.head,
        base: input.base,
        title: input.title,
      };
      await writeAtomically(file, `${JSON.stringify([...pullRequests, pullRequest], null, 2)}\n`);
      return pullRequest;
    });
  }

  #change(
    id: string,
    change: (ticket: StoredTicket, tickets: ReadonlyMap<string, Found>) => StoredTicket | Promise<StoredTicket>,
  ): Promise<void> {
    return this.#serially(async () => {
      const tickets = await this.#readAll();
      const found = require(tickets, id);
      await this.#write(await change(found.ticket, tickets), found.file);
    });
  }

  /** A blocker of this repo, or of another Local repo (`local/name#n`) through its tracker. */
  async #blocker(tickets: ReadonlyMap<string, Found>, id: string): Promise<Pick<Ticket, "state"> | undefined> {
    const elsewhere = crossRepoTicket(id);
    if (elsewhere === undefined) return tickets.get(id)?.ticket;
    return this.#repos?.(elsewhere.repo)?.getTicket(elsewhere.id);
  }

  async #requireBlocker(tickets: ReadonlyMap<string, Found>, id: string): Promise<void> {
    if ((await this.#blocker(tickets, id)) === undefined) throw new Error(`No Ticket ${id}`);
  }

  #serially<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #readAll(): Promise<Map<string, Found>> {
    let files: string[];
    try {
      files = await readdir(this.#issues);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw error;
    }
    const tickets = new Map<string, Found>();
    for (const file of files.sort()) {
      const number = FILE_NAME.exec(file)?.[1];
      if (number === undefined) continue;
      const id = String(Number(number));
      tickets.set(id, { ticket: parseTicket(id, await readFile(join(this.#issues, file), "utf8")), file });
    }
    return tickets;
  }

  async #write(ticket: StoredTicket, file: string): Promise<void> {
    await mkdir(this.#issues, { recursive: true });
    await writeAtomically(join(this.#issues, file), renderTicket(ticket));
  }

  #ticket(ticket: StoredTicket, file: string): Ticket {
    return {
      id: ticket.id,
      title: ticket.title,
      body: ticket.body,
      labels: [...ticket.labels],
      blockedBy: [...ticket.blockedBy],
      state: ticket.state,
      url: pathToFileURL(join(this.#issues, file)).href,
    };
  }
}

interface Found {
  readonly ticket: StoredTicket;
  readonly file: string;
}

function require(tickets: ReadonlyMap<string, Found>, id: string): Found {
  const found = tickets.get(id);
  if (!found) throw new Error(`No Ticket ${id}`);
  return found;
}

/** A `Blocked by:` entry as an id: `03` is `3`, and another repo's `local/name#03` is `local/name#3`. */
function blockerId(part: string): string {
  const elsewhere = crossRepoTicket(part);
  return elsewhere === undefined ? String(Number(part)) : `${elsewhere.repo}#${Number(elsewhere.id)}`;
}

function matches(ticket: StoredTicket, filter: TicketFilter): boolean {
  const state = filter.state ?? "all";
  if (state !== "all" && ticket.state !== state) return false;
  return (filter.labels ?? []).every((label) => ticket.labels.includes(label));
}

/** `01-add-a-dark-mode-toggle.md`: numbered from 01, as Matt Pocock's local tickets are. */
function fileName(ticket: StoredTicket): string {
  const slug = ticket.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${ticket.id.padStart(2, "0")}-${slug || "ticket"}.md`;
}

function escapeLines(text: string): string {
  return text
    .split("\n")
    .map((line) => (/^\\*<!-- sf:/.test(line) ? `\\${line}` : line))
    .join("\n");
}

function unescapeLines(lines: readonly string[]): string {
  return lines.map((line) => (/^\\+<!-- sf:/.test(line) ? line.slice(1) : line)).join("\n");
}

function renderTicket(ticket: StoredTicket): string {
  const lines = [
    `# ${ticket.id.padStart(2, "0")}: ${ticket.title}`,
    "",
    `**Status:** ${ticket.state}`,
    "",
    `**Labels:** ${ticket.labels.length === 0 ? "None" : ticket.labels.map((label) => `\`${label}\``).join(", ")}`,
    "",
    `**Blocked by:** ${ticket.blockedBy.length === 0 ? "None (can start immediately)" : ticket.blockedBy.join(", ")}`,
    "",
    BODY,
    escapeLines(ticket.body),
    END_BODY,
    "",
    "## Comments",
    "",
  ];
  for (const comment of ticket.comments) {
    lines.push(`${MARK}comment ${comment.author} -->`, escapeLines(comment.body), END_COMMENT, "");
  }
  return lines.join("\n");
}

function parseTicket(id: string, text: string): StoredTicket {
  const lines = text.split("\n");
  const header = (name: string) =>
    lines.find((line) => line.startsWith(`**${name}:**`))?.slice(name.length + 5).trim() ?? "";
  const title = /^# \d+: (.*)$/.exec(lines[0] ?? "")?.[1] ?? "";
  const bodyStart = lines.indexOf(BODY);
  const bodyEnd = lines.indexOf(END_BODY, bodyStart + 1);
  if (bodyStart === -1 || bodyEnd === -1) throw new Error(`Ticket ${id}'s file has no body markers`);
  const comments: TicketComment[] = [];
  for (let index = bodyEnd + 1; index < lines.length; index++) {
    const author = COMMENT.exec(lines[index]!)?.[1];
    if (author === undefined) continue;
    const end = lines.indexOf(END_COMMENT, index + 1);
    if (end === -1) break;
    comments.push({ author, body: unescapeLines(lines.slice(index + 1, end)) });
    index = end;
  }
  const blockedBy = header("Blocked by");
  return {
    id,
    title,
    body: unescapeLines(lines.slice(bodyStart + 1, bodyEnd)),
    labels: [...header("Labels").matchAll(/`([^`]*)`/g)].map((match) => match[1]!),
    blockedBy: /^None\b/.test(blockedBy) || blockedBy === "" ? [] : blockedBy.split(",").map((part) => blockerId(part.trim())),
    state: header("Status") === "closed" ? "closed" : "open",
    comments,
  };
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

/** Writes a whole file under a temporary name, then renames it into place, so a reader never sees half of it. */
async function writeAtomically(file: string, content: string): Promise<void> {
  await mkdir(join(file, ".."), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, content);
  await rename(temporary, file);
}

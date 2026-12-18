import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { mcpModelToolName, shortSkillVersion, type TaskCost, type TaskEarlierTurns } from "../protocol.ts";
import { NotConnectedError } from "./not-connected.ts";
import type { GitHubCiTally, GitHubConnector, GitHubFile, GitHubFolder, GitHubItem, GitHubUnreadable } from "./github-connector.ts";
import { notificationLine, type GitHubNotificationsConnector } from "./github-notifications.ts";
import type { AssistantRuntime, Lookups, RecalledNote, TaskAttachment } from "./runtime.ts";
import { factsPrompt } from "./facts.ts";
import { suggestedRepos } from "./outbound.ts";
import { privateReads } from "./private-reads.ts";
import { mcpResultText } from "./tools.ts";
import { trackedSeriesLine } from "./tracked.ts";

/** What each canned Task costs. */
export const CANNED_TASK_COST: TaskCost = {
  inputTokens: 1000,
  outputTokens: 200,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  estimatedUsd: 0.01,
};

/** The one step the canned Assistant reports for every Task. */
export const CANNED_STEP = "Thinking it over (canned)";

/** "suggest an Order: <request> repo:<owner/name or folder path>" makes the canned Assistant suggest that Order. */
const SUGGEST = /^\s*suggest an order:\s*/i;
/** "send <who>: <text>" makes the canned Assistant propose sending it. */
const SEND = /^\s*send\s+([^:]+):\s*([\s\S]*)$/i;
/** Each `repo:` names a Target Repo; several make a multi-repo Order. */
const REPO = /\s*\brepo:(\S+)/gi;
/** "comment on <owner/name>#<number>: <text>" makes the canned Assistant propose that GitHub comment. */
const GITHUB_COMMENT = /^\s*comment on\s+([^\s#]+)#(\d+)\s*:\s*([\s\S]+)$/i;
/** "open issue on <owner/name>: <title> | <text>" makes the canned Assistant propose that GitHub issue. */
const GITHUB_ISSUE = /^\s*open issue on\s+(\S+)\s*:\s*([^|]+?)\s*(?:\|\s*([\s\S]*))?$/i;

/** "action items: <text> [due YYYY-MM-DD] | <text>…" makes the canned Assistant write each as a `<todo>` line (spec #263). */
const ACTION_ITEMS = /^\s*action items:\s*([\s\S]+)$/i;

/** "look up github: <search>" makes the canned Assistant search GitHub. */
const LOOK_UP = /^\s*look up github\s*(?::\s*([\s\S]*))?$/i;
/**
 * "look up github issue: owner/name#14", "look up github file: owner/name:path@ref" (path and ref optional)
 * or "look up github ci: owner/name#14" (or `owner/name@branch`, or the default branch) makes it read GitHub.
 */
const GITHUB_READ = /^\s*look up github (issue|file|ci)\s*:\s*([\s\S]*)$/i;

/** A check or workflow run tally in one line: how it went, and each failed one with its link. */
function tallyText(label: string, tally: GitHubCiTally | GitHubUnreadable): string {
  if ("unreadable" in tally) return `${label}: can't read them (${tally.unreadable})`;
  if (tally.result === "failure") return `${label}: failure (${tally.failed} of ${tally.total} failed): ${tally.failures.map((run) => `${run.name} ${run.link}`).join(", ")}`;
  if (tally.result === "pending") return `${label}: pending (${tally.pending} of ${tally.total} still running)`;
  if (tally.result === "success") return `${label}: success (${tally.passed} of ${tally.total} passed)`;
  return `${label}: none`;
}

function itemText(item: GitHubItem): string {
  const state = item.merged === true ? "merged" : item.state;
  const latest = item.comments.at(-1);
  return [
    `${item.kind === "pr" ? "PR" : "Issue"} ${item.repo}#${item.number} ${item.title} (${state}, by ${item.author}) ${item.link}`,
    item.body,
    item.commentCount === 0 || latest === undefined ? "Comments: none." : `Comments: ${item.commentCount}. Latest: ${latest.author}: ${latest.body}`,
    ...(item.reviews === undefined ? [] : [item.reviews.length === 0 ? "Reviews: none." : `Reviews: ${item.reviews.map((review) => `${review.author} ${review.state}`).join(", ")}.`]),
    ...(item.checks === undefined ? [] : [tallyText("Checks", item.checks)]),
  ].join("\n");
}

function fileText(found: GitHubFile | GitHubFolder): string {
  const where = `${found.repo}:${found.path}${found.ref === undefined ? "" : `@${found.ref}`}`;
  if (found.kind === "file") return `${where}\n${found.text}`;
  return [where, ...found.entries.map((entry) => `• ${entry.type} ${entry.name}`)].join("\n");
}

/** "use the <name> skill", anywhere in the request, makes the canned Assistant load that Skill, if the Task was given it. */
const USE_SKILL = /\buse the ([a-z0-9]+(?:-[a-z0-9]+)*) skill\b/i;

/** "call mcp <connection> <tool>: <JSON arguments>" makes the canned Assistant call one of the Task's MCP tools, as the model would: an Ask tool's call is proposed. */
const CALL_MCP = /^\s*call mcp\s+([a-z0-9-]+)\s+(\S+)\s*(?::\s*([\s\S]*))?$/i;

/**
 * "read memory, then call mcp <connection> <tool>: <JSON arguments>" makes the canned Assistant read its memory (a
 * private read) and then call the tool, through the same close-after-a-private-read rule as the Claude runtime (#257).
 */
const CALL_MCP_AFTER_READ = /^\s*read memory,?\s*then\s+(call mcp\s[\s\S]*)$/i;

/** "order status" (or "order status <id>") makes the canned Assistant read an Order's status from the factory, as the model would with order_status. */
const ORDER_STATUS = /^\s*order status\s*(?::?\s*(\S+))?\s*$/i;

/** "look up github notifications" makes the canned Assistant list them. */
const LOOK_UP_NOTIFICATIONS = /^\s*look up github notifications\s*$/i;

/**
 * "recall notes: <words>" makes the canned Assistant look through the owner's notes, as the model would with note_recall.
 * "recall note", "note recall" or the tool's own name `note_recall` work too, and the colon may be left out.
 */
const RECALL_NOTES = /^\s*(?:recall notes?|note[_ ]recall)(?:\s*:\s*|\s+|$)([\s\S]*)$/i;

/**
 * "track: <name> = <number> [unit]; …" makes the canned Assistant track those values, as the model would on a
 * schedule's run (spec #261): it says which earlier values it was given, and ends with a `<tracked>` line for each.
 */
const TRACK = /^\s*track:\s*([\s\S]+)$/i;
const TRACKED_VALUE = /^(.+?)\s*=\s*(-?\d+(?:\.\d+)?)(?:\s+(\S+))?$/;

/** "show my facts" makes the canned Assistant answer with the end of the system prompt a real one gets: the owner's facts. */
const SHOW_FACTS = /^\s*show my facts\s*$/i;

/**
 * "propose remembering: <fact>" (a `|` between several) makes it end its answer with a `<remember>` block for each,
 * as the model may when the owner says something lasting (facts.ts, REMEMBER_INSTRUCTIONS).
 */
const PROPOSE_REMEMBERING = /^\s*propose remembering\s*:\s*([\s\S]+)$/i;

/**
 * "add to lists: <name>: <item>, <key>: <value> | <name>: …" makes the canned Assistant end its answer with a
 * `<list>` line for each item (spec #273, LIST_INSTRUCTIONS): the factory adds them, and proposes any changed value.
 */
const ADD_TO_LISTS = /^\s*add to lists\s*:\s*([\s\S]+)$/i;

/** The `<list>` lines for "add to lists: …": each group's name before its first ": ", its items split on commas, a key before an item's first colon. */
function cannedListLines(groups: string): string[] {
  return groups.split("|").flatMap((group) => {
    const colon = group.indexOf(": ");
    if (colon === -1) return [];
    const name = group.slice(0, colon).trim();
    return group
      .slice(colon + 2)
      .split(",")
      .flatMap((raw) => {
        const item = raw.trim();
        const at = item.indexOf(":");
        if (item === "") return [];
        return at === -1 ? [`<list name="${name}">${item}</list>`] : [`<list name="${name}" key="${item.slice(0, at).trim()}">${item.slice(at + 1).trim()}</list>`];
      });
  });
}

/**
 * The factory's request to draft a Skill (spec #264, the foreman's skill-drafts.ts): the canned Assistant
 * answers with one `<skill>` block, named as asked or from the request's words.
 */
const DRAFT_SKILL = /^Draft an Assistant Skill \(a SKILL\.md\)/;

/** A drafted SKILL.md, as the canned Assistant writes one from the factory's drafting request. */
function cannedSkillDraft(prompt: string): string {
  const named = /^Name it exactly: (\S+)$/m.exec(prompt)?.[1];
  let request = "";
  try {
    request = String(JSON.parse(/^Request: (".*")$/m.exec(prompt)?.[1] ?? '""'));
  } catch {
    request = "";
  }
  const words = request.replace(/\s+/g, " ").trim();
  const name = named ?? (words.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").split("-").slice(0, 6).join("-").slice(0, 64) || "canned-skill");
  return [
    "A Skill drafted by the canned Assistant.",
    "<skill>",
    "---",
    `name: ${name}`,
    `description: Answers "${words}" the way an earlier answer did.`,
    "---",
    `# ${name}`,
    "",
    `When the owner asks: ${words}`,
    "Answer the way the earlier answer did, with what is true now.",
    "</skill>",
  ].join("\n");
}

/** One recalled note: its title, its text, and each attachment's name (with its kind and caption). */
function noteText({ title, body, attachments }: RecalledNote): string {
  const files = attachments.map(({ name, kind, caption }) => `${name} (${caption === "" ? kind : `${kind}, ${caption}`})`);
  return [`• ${title}`, ...(body === "" ? [] : [body]), ...(files.length === 0 ? [] : [`Attachments: ${files.join(", ")}`])].join("\n");
}

/** Resolves once `file`, looking every 100 ms. */
async function untilExists(file: string): Promise<void> {
  for (;;) {
    try {
      await access(file);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/**
 * A stand-in for the model, for running the factory without credentials and
 * for tests: it researches nothing, and says so. On cue it reads the owner's
 * GitHub or notes, or calls one of the Task's MCP tools (as the real one would, so
 * they can be tried end to end without a model), proposes an
 * action (a GitHub comment or issue among them) or suggests an Order, so the
 * approvals can be tried too.
 */
export class CannedResearchRuntime implements AssistantRuntime {
  readonly #delayMs: number;
  readonly #holdFile: string | undefined;
  /** With `holdFile` (tests), each Task answers only once that file exists, so a test decides when its Task ends. */
  constructor(options: { delayMs?: number; holdFile?: string } = {}) {
    this.#delayMs = options.delayMs ?? 0;
    this.#holdFile = options.holdFile;
  }

  /** What GitHub's search says: matches, or why it can't look (not connected, refused, gateway down). */
  async #searchGitHub(github: GitHubConnector | undefined, words: string): Promise<string> {
    if (github === undefined) return "GitHub isn't connected, so I can't search issues and pull requests.";
    try {
      const hits = await github.search({ text: words, limit: 5 });
      if (hits.length === 0) return `GitHub issues and PRs matching "${words}": none.`;
      const lines = hits.map((hit) => `• ${hit.kind === "pr" ? "PR" : "Issue"} ${hit.repo}#${hit.number} ${hit.title} (${hit.state}, by ${hit.author}) ${hit.link}`);
      return `GitHub issues and PRs matching "${words}":\n${lines.join("\n")}`;
    } catch (error) {
      if (error instanceof NotConnectedError) return error.message;
      throw error;
    }
  }

  /** What one of GitHub's reads says (an issue or PR, a file or folder, CI), or why it can't look. */
  async #readGitHub(github: GitHubConnector | undefined, what: string, target: string): Promise<string> {
    if (github === undefined) return "GitHub isn't connected, so I can't read it.";
    try {
      if (what === "issue") {
        const [, repo = target, number = "0"] = /^(\S+)#(\d+)$/.exec(target) ?? [];
        return itemText(await github.read({ repo, number: Number(number) }));
      }
      if (what === "file") {
        const [, repo = target, path, ref] = /^([^:@\s]+)(?::([^@]*))?(?:@(\S+))?$/.exec(target) ?? [];
        return fileText(await github.file({ repo, ...(path !== undefined && { path }), ...(ref !== undefined && { ref }) }));
      }
      const [, repo = target, pr, ref] = /^([^#@\s]+)(?:#(\d+)|@(\S+))?$/.exec(target) ?? [];
      const report = await github.ci({ repo, ...(pr !== undefined && { pr: Number(pr) }), ...(ref !== undefined && { ref }) });
      return [`CI for ${report.repo} ${report.target}: ${report.result}`, tallyText("Check runs", report.checkRuns), tallyText("Workflow runs", report.workflowRuns), tallyText("Commit statuses", report.statuses)].join("\n");
    } catch (error) {
      if (error instanceof NotConnectedError) return error.message;
      throw error;
    }
  }

  /** The unread notifications, or why it can't list them (not connected, refused, gateway down). */
  async #listNotifications(notifications: GitHubNotificationsConnector | undefined): Promise<string> {
    if (notifications === undefined) return "GitHub isn't connected, so I can't list your notifications.";
    try {
      const unread = await notifications.unread(10);
      if (unread.length === 0) return "No unread GitHub notifications.";
      return `Unread GitHub notifications (${unread.length}):\n${unread.map((notification) => `• ${notificationLine(notification)}`).join("\n")}`;
    } catch (error) {
      if (error instanceof NotConnectedError) return error.message;
      throw error;
    }
  }

  /**
   * One of the Task's MCP tools, called as the Claude runtime would (only a
   * tool the Task was given): what it answered, or why not. An Ask tool's
   * call is proposed to the owner instead, as canUseTool does on Claude.
   */
  async #callMcp(lookups: Lookups | undefined, connection: string, tool: string, args: string): Promise<string> {
    const given = lookups?.mcpTools?.find((candidate) => candidate.name === connection)?.tools.find((candidate) => candidate.name === tool);
    const reach = given?.switch === "ask" ? lookups?.proposeMcp : lookups?.callMcp;
    if (given === undefined || reach === undefined) return `The Task wasn't given ${tool} on the MCP connection ${connection}, so it wasn't called.`;
    let parsed: unknown;
    try {
      parsed = args.trim() === "" ? {} : JSON.parse(args);
    } catch {
      parsed = undefined;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "The arguments for an MCP tool are a JSON object.";
    if (given.switch === "ask") return lookups!.proposeMcp!(connection, tool, parsed as Record<string, unknown>);
    try {
      const answer = await lookups!.callMcp!(connection, tool, parsed as Record<string, unknown>);
      return `${connection} · ${tool} ${answer.isError ? "said it failed" : "answered"}:\n${mcpResultText(answer)}`;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /** Its memory read first, then one of the Task's MCP tools called unless the private read closed it (private-reads.ts). */
  async #callMcpAfterRead(lookups: Lookups | undefined, cue: string): Promise<string> {
    const [, connection = "", tool = "", args = ""] = CALL_MCP.exec(cue) ?? [];
    if (lookups === undefined) return this.#callMcp(lookups, connection.toLowerCase(), tool, args);
    const reads = privateReads(lookups, lookups.mcpTools);
    await reads.lookups.recall(connection);
    const refused = reads.closed(mcpModelToolName(connection.toLowerCase(), tool));
    if (refused !== undefined) return `I read my memory, then ${tool} on ${connection.toLowerCase()} was refused: ${refused}`;
    return `I read my memory, then ${await this.#callMcp(reads.lookups, connection.toLowerCase(), tool, args)}`;
  }

  /** The owner's notes matching the words, read through the Task's own (access-logged) `recallNotes`, or why it can't. */
  async #recallNotes(lookups: Lookups | undefined, words: string): Promise<string> {
    if (lookups?.recallNotes === undefined) return "I can't read your notes here.";
    const found = await lookups.recallNotes(words);
    if (found.length === 0) return `Your notes matching "${words}": none.`;
    return [`Your notes matching "${words}" (${found.length}):`, ...found.map(noteText)].join("\n");
  }

  /** A Skill the Task was given, loaded from its read-only plugin as the real one would: its SKILL.md. */
  async #useSkill(lookups: Lookups | undefined, name: string): Promise<string> {
    const skills = lookups?.skills;
    const skill = skills?.skills.find((given) => given.name === name);
    if (skills === undefined || skill === undefined) return `No Skill called ${name} was given for this Task.`;
    const text = await readFile(join(skills.plugin, "skills", name, "SKILL.md"), "utf8");
    lookups?.loadedSkill?.(name);
    return `Loaded the ${name} Skill (version ${shortSkillVersion(skill.version)}):\n${text}`;
  }

  /** Its answer, ending with which Attachments reached it (name, kind, and the bytes that arrived), so a test can tell. */
  async research(text: string, reportCost: (cost: TaskCost) => void, lookups?: Lookups, attachments: readonly TaskAttachment[] = [], earlier?: TaskEarlierTurns): Promise<string> {
    // One fixed step, before it waits, so a test sees a Task's live line while it works.
    lookups?.progressed?.({ step: CANNED_STEP });
    if (this.#delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.#delayMs));
    if (this.#holdFile !== undefined) await untilExists(this.#holdFile);
    reportCost(CANNED_TASK_COST);
    const latest = earlier?.turns.at(-1);
    // Which earlier turn reached it, so a test can tell a follow-up carried its conversation.
    const answer = `${await this.#answer(text, lookups)}${latest === undefined ? "" : `\nEarlier in this conversation (${earlier!.turns.length} ${earlier!.turns.length === 1 ? "turn" : "turns"}): "${latest.text}"`}`;
    if (attachments.length === 0) return answer;
    const received = attachments.map(({ name, kind, bytes }) => `${name} (${kind}, ${bytes === undefined ? "no bytes" : `${bytes.length} bytes`})`);
    return `${answer}\nAttachments received: ${received.join(", ")}.`;
  }

  /** The earlier values it was given, and a `<tracked>` line for each value in the cue. */
  #track(lookups: Lookups | undefined, values: string): string {
    const given = lookups?.tracked ?? [];
    const lines = values.split(";").flatMap((value) => {
      const [, name, number, unit] = TRACKED_VALUE.exec(value.trim()) ?? [];
      if (name === undefined || number === undefined) return [];
      return [`<tracked name="${name}"${unit === undefined ? "" : ` unit="${unit}"`}>${number}</tracked>`];
    });
    return [
      "Canned tracked values: the canned Assistant looks nothing up.",
      given.length === 0 ? "Earlier values I was given: none." : "Earlier values I was given:",
      ...given.map(trackedSeriesLine),
      ...lines,
    ].join("\n");
  }

  async #answer(text: string, lookups: Lookups | undefined): Promise<string> {
    const track = TRACK.exec(text);
    if (track) return this.#track(lookups, track[1]!);
    if (LOOK_UP_NOTIFICATIONS.test(text)) return this.#listNotifications(lookups?.githubNotifications);
    if (DRAFT_SKILL.test(text)) return cannedSkillDraft(text);
    if (SHOW_FACTS.test(text)) return factsPrompt(lookups?.facts) || "You have no facts.";
    const remembering = PROPOSE_REMEMBERING.exec(text);
    if (remembering) {
      const blocks = remembering[1]!.split("|").map((fact) => `<remember>${fact.trim()}</remember>`);
      return `Noted.\n${blocks.join("\n")}`;
    }
    const addToLists = ADD_TO_LISTS.exec(text);
    if (addToLists) return ["I've put those on your lists.", ...cannedListLines(addToLists[1]!)].join("\n");
    const orderStatus = ORDER_STATUS.exec(text);
    if (orderStatus) return lookups?.orderStatus === undefined ? "I can't read an Order's status here." : lookups.orderStatus(orderStatus[1]);
    const recallNotes = RECALL_NOTES.exec(text);
    if (recallNotes) return this.#recallNotes(lookups, recallNotes[1]!.trim());
    const afterRead = CALL_MCP_AFTER_READ.exec(text);
    if (afterRead) return this.#callMcpAfterRead(lookups, afterRead[1]!);
    const callMcp = CALL_MCP.exec(text);
    if (callMcp) return this.#callMcp(lookups, callMcp[1]!.toLowerCase(), callMcp[2]!, callMcp[3] ?? "");
    const read = GITHUB_READ.exec(text);
    if (read) return this.#readGitHub(lookups?.github, read[1]!.toLowerCase(), read[2]!.trim());
    const lookUp = LOOK_UP.exec(text);
    if (lookUp) return this.#searchGitHub(lookups?.github, (lookUp[1] ?? "").trim());
    if (SUGGEST.test(text)) {
      const rest = text.replace(SUGGEST, "");
      const repos = suggestedRepos([...rest.matchAll(REPO)].map((match) => match[1]));
      const suggestion = { request: rest.replace(REPO, "").trim(), ...repos, reason: "You asked the canned Assistant to suggest it." };
      return `Suggested an Order for your Inbox.\n<order-suggestion>${JSON.stringify(suggestion)}</order-suggestion>`;
    }
    const comment = GITHUB_COMMENT.exec(text);
    if (comment) {
      const github = { op: "comment", repo: comment[1]!, number: Number(comment[2]), body: comment[3]!.trim() };
      return `Drafted a GitHub comment; it waits for your approval in the Inbox.\n<outbound-action>${JSON.stringify({ github })}</outbound-action>`;
    }
    const issue = GITHUB_ISSUE.exec(text);
    if (issue) {
      const github = { op: "open-issue", repo: issue[1]!, title: issue[2]!.trim(), body: (issue[3] ?? "").trim() };
      return `Drafted a GitHub issue; it waits for your approval in the Inbox.\n<outbound-action>${JSON.stringify({ github })}</outbound-action>`;
    }
    const send = SEND.exec(text);
    if (send) {
      const [, target, body] = send;
      const action = { kind: "send", target: target!.trim(), summary: `Send a message to ${target!.trim()}`, body: body!.trim() };
      return `Drafted it; it waits for your approval in the Inbox.\n<outbound-action>${JSON.stringify(action)}</outbound-action>`;
    }
    const actionItems = ACTION_ITEMS.exec(text);
    if (actionItems) {
      const lines = actionItems[1]!.split("|").map((item) => {
        const dated = /^(.*?)\s+due\s+(\d{4}-\d{2}-\d{2})\s*$/i.exec(item.trim());
        return dated === null ? `<todo>${item.trim()}</todo>` : `<todo due="${dated[2]}">${dated[1]!.trim()}</todo>`;
      });
      return ["Here are your action items.", ...lines].join("\n");
    }
    const useSkill = USE_SKILL.exec(text);
    if (useSkill) return this.#useSkill(lookups, useSkill[1]!.toLowerCase());
    return `Canned research on "${text}": the canned Assistant looks nothing up. Set ASSISTANT_RUNTIME=agent-sdk for real research.`;
  }
}

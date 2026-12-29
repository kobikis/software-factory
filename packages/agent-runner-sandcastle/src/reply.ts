import { parseReview, type AgentQuestion, type RequestedIssue } from "@software-factory/foreman";

/** Printed by the agent when its work is completely done. */
export const COMPLETE = "<promise>COMPLETE</promise>";

/**
 * Appended to Claude Code's system prompt on every invocation. Headless Claude
 * can't wait for the owner mid-turn, so the agent ends its turn with either
 * questions or the completion signal, and the runner resumes the same session
 * with the owner's reply.
 */
export const REPLY_PROTOCOL = `You are running headless inside the Software Factory. The owner cannot reply while you work: every message you get after this one is the owner's reply to your last questions.

When you need the owner's input, end your turn with your questions in one block, then stop and wait:
<questions>
[{"question": "…", "recommendedAnswer": "…"}]
</questions>
The block holds a JSON array. Give each question the answer you would pick yourself as "recommendedAnswer". The owner may send it as it is, so never let it claim that something was done, or give a number or result, that you haven't seen: when only the owner can supply the answer, leave "recommendedAnswer" out. Ask one round at a time.

When your work is completely done, end your turn with ${COMPLETE}

The factory's Brain holds cross-repo decisions, Dossiers of past Orders, the owner's preferences and lessons. Search it, and every Target Repo's GLOSSARY.md and docs/adr, with the search_brain tool, and read a page with read_brain_page.
You can't write the Brain. To propose a change, put one block per change in your final message:
<brain-proposal>
{"kind": "decision", "title": "…", "text": "markdown"}
</brain-proposal>
Kinds: "decision" (a new cross-repo decision; add "corrects": "<Brain path>" when it corrects an earlier page, and in an Order with several Target Repos "repos": ["owner/a", "owner/b"] when it is about the contract between them), "preference" ("text" only: how the owner likes to work), "lesson" ("title" and "text"; add "scope": "repo" for a lesson about this Target Repo alone, which becomes a pull request against its agent instructions or the markdown file named in "path" (in an Order with several Target Repos, name which one with "repo": "owner/name"), else it is kept in the Brain, where "audience" and "areas" lists aim it at the agents and areas of code it is for), and "dossier" ("heading" and "text": a section for this Order's Dossier). A Dossier section is recorded at once; everything else waits for the owner's approval. A closed Dossier never changes: propose a decision that corrects it instead.`;

/**
 * Appended after REPLY_PROTOCOL for Runs with a finish check: the factory runs
 * the repo's whole Test command itself when the agent is done, so the agent
 * doesn't spend its Run on full suites that will run again.
 */
export const FINISH_CHECK_PROTOCOL = `When you end your work, the factory runs the repo's whole Test command itself, from a fresh install, and gives you back anything that fails. So while you work, run only the tests that cover what you change, and the typecheck or lint if it is quick. Don't run the whole test suite to finish: that check is the factory's. From a browser or end-to-end suite, which the Test command may leave out, run the files your change touches, never the whole suite. If a command needs more than a few minutes, narrow it rather than wait for it.`;

/**
 * Appended after REPLY_PROTOCOL for devops Runs only: the one Role that may ask
 * for real (production) credentials. Each request waits for the owner in the
 * Inbox, and an approval covers one turn (ADR-0007).
 */
export const CREDENTIALS_PROTOCOL = `Your environment holds only dev and test values of the Run Recipe's Required secrets. If, and only if, your task genuinely cannot be done without the real production value of one of them, end your turn with one block naming them and saying why, then stop and wait:
<credentials>
{"secrets": ["NAME"], "reason": "…"}
</credentials>
The owner approves or denies every request. If approved, your next turn has the values in its environment, for that one turn only; ask again if a later turn needs them. If denied, the Run ends. Never print, log, commit or write a credential to a file.`;

/**
 * Appended after REPLY_PROTOCOL for Runs with MCP connections (ADR-0023): a
 * call to an Ask tool waits for the owner in the Inbox, and the factory ends
 * the turn itself, whatever the agent says next.
 */
export const MCP_ASK_PROTOCOL = `An MCP call that waits for the owner's approval ends your turn: when a tool answers that your call waits for the owner, stop at once and say nothing more. The factory resumes this session with the call's result once the owner approves it, or with their note if they reject it.`;

/**
 * Appended after REPLY_PROTOCOL for Implementers: how to have issues filed,
 * which no sandbox can do itself (#362).
 */
export const ISSUES_PROTOCOL = `If, and only if, your task asks for new GitHub issues, the factory files them for you. Do everything else you can first, then end your turn with all of them in one block, then stop and wait:
<issues>
[{"title": "…", "body": "markdown", "labels": ["…"]}]
</issues>
The block holds a JSON array, in the order you want them filed. They go to this Target Repo, and only once the owner approves them. Use only labels the repo has, or leave "labels" out. Your next message has their numbers, or says why they weren't filed: never write a number you weren't given, and never end your work before you have the answer.`;

/** What the agent's last turn means for its Run. */
export type Reply =
  | { readonly kind: "issues"; readonly issues: readonly RequestedIssue[] }
  | { readonly kind: "asked"; readonly questions: readonly AgentQuestion[]; readonly preamble?: string }
  | { readonly kind: "credentials"; readonly secrets: readonly string[]; readonly reason: string }
  | { readonly kind: "finished"; readonly summary?: string }
  | { readonly kind: "silent" };

const QUESTIONS = /<questions>([\s\S]*?)<\/questions>/;
const CREDENTIALS = /<credentials>([\s\S]*?)<\/credentials>/;
const ISSUES = /<issues>([\s\S]*?)<\/issues>/;
const BRAIN_PROPOSAL = /<brain-proposal>([\s\S]*?)<\/brain-proposal>/g;

/**
 * Takes the Brain proposal blocks out of the agent's final text. Each block
 * that holds a JSON object is a proposal; the Foreman checks what is in it.
 * The rest of the text is the agent's reply as usual.
 */
export function extractBrainProposals(text: string): { readonly proposals: readonly object[]; readonly rest: string } {
  const proposals: object[] = [];
  for (const [, body] of text.matchAll(BRAIN_PROPOSAL)) {
    try {
      const parsed: unknown = JSON.parse(body!.trim());
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) proposals.push(parsed);
      else console.error("Ignoring a Brain proposal that isn't a JSON object");
    } catch {
      console.error("Ignoring a Brain proposal that isn't JSON");
    }
  }
  const rest = text.replace(BRAIN_PROPOSAL, "").replace(/\n{3,}/g, "\n\n").trim();
  return { proposals, rest };
}

/**
 * Reads the agent's final text. The completion signal finishes; a credentials
 * or questions block asks. Without any of them, a Reviewer's or Lens's verdict
 * (`<verdict>pass</verdict>` or `<verdict>changes</verdict>`) finishes too,
 * with the whole text as the summary the review reads: a Reviewer is told to
 * end with its verdict, and often leaves the signal out. Plain text without
 * any of these is the agent talking to the owner and waiting, so it becomes a
 * single question. From a Run that may have issues filed (`mayFileIssues`), an
 * issues block comes before all of them: an agent that says it is done in the
 * same breath has still not heard the numbers.
 */
export function interpretReply(text: string, { mayFileIssues = false }: { readonly mayFileIssues?: boolean } = {}): Reply {
  const issues = mayFileIssues ? ISSUES.exec(text) : null;
  if (issues) return { kind: "issues", issues: parseIssues(issues[1]!.trim()) };
  if (text.includes(COMPLETE)) {
    const summary = text.replace(COMPLETE, "").trim();
    return summary ? { kind: "finished", summary } : { kind: "finished" };
  }
  const credentials = CREDENTIALS.exec(text);
  if (credentials) return parseCredentials(credentials[1]!.trim(), text.slice(0, credentials.index).trim());
  const block = QUESTIONS.exec(text);
  if (block) {
    const preamble = text.slice(0, block.index).trim();
    const questions = parseQuestions(block[1]!.trim());
    if (questions.length > 0) return { kind: "asked", questions, ...(preamble && { preamble }) };
    return preamble ? { kind: "asked", questions: [{ question: preamble }] } : { kind: "silent" };
  }
  const plain = text.trim();
  if (parseReview(plain) !== undefined) return { kind: "finished", summary: plain };
  return plain ? { kind: "asked", questions: [{ question: plain }] } : { kind: "silent" };
}

/** A credentials block: the secrets' names and why. Without a reason in the block, the words before it are the reason. */
function parseCredentials(body: string, preamble: string): Reply {
  let secrets: string[] = [];
  let reason = "";
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (Array.isArray(parsed.secrets)) {
      secrets = parsed.secrets
        .filter((name): name is string => typeof name === "string" && name.trim() !== "")
        .map((name) => name.trim());
    }
    if (typeof parsed.reason === "string") reason = parsed.reason.trim();
  } catch {
    // Not JSON: a request that names nothing, which the Foreman refuses.
  }
  return { kind: "credentials", secrets, reason: reason || preamble };
}

/** An issues block's issues. What isn't one, or isn't JSON, gives none, which the Foreman tells the agent. */
function parseIssues(body: string): readonly RequestedIssue[] {
  try {
    const parsed: unknown = JSON.parse(body);
    if (!Array.isArray(parsed)) return [];
    const issues = parsed.map((item): RequestedIssue | undefined => {
      const { title, body: text, labels } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      if (typeof title !== "string" || typeof text !== "string") return undefined;
      return { title, body: text, labels: Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string") : [] };
    });
    // All or none: a list with a hole in it would be filed out of step with what the agent asked for.
    return issues.includes(undefined) ? [] : (issues as RequestedIssue[]);
  } catch {
    return [];
  }
}

function parseQuestions(body: string): readonly AgentQuestion[] {
  if (!body) return [];
  try {
    const parsed: unknown = JSON.parse(body);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const questions = list.flatMap((item): AgentQuestion[] => {
      if (typeof item === "string" && item.trim()) return [{ question: item.trim() }];
      if (typeof item !== "object" || item === null) return [];
      const { question, recommendedAnswer } = item as Record<string, unknown>;
      if (typeof question !== "string" || !question.trim()) return [];
      return [
        {
          question: question.trim(),
          ...(typeof recommendedAnswer === "string" && recommendedAnswer.trim() && { recommendedAnswer: recommendedAnswer.trim() }),
        },
      ];
    });
    if (questions.length > 0) return questions;
  } catch {
    // Not JSON: the owner still gets the agent's words, as one question.
  }
  return [{ question: body }];
}

import type { AgentQuestion } from "@software-factory/foreman";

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
The block holds a JSON array. Give each question the answer you would pick yourself as "recommendedAnswer". Ask one round at a time.

When your work is completely done, end your turn with ${COMPLETE}`;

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

/** What the agent's last turn means for its Run. */
export type Reply =
  | { readonly kind: "asked"; readonly questions: readonly AgentQuestion[]; readonly preamble?: string }
  | { readonly kind: "credentials"; readonly secrets: readonly string[]; readonly reason: string }
  | { readonly kind: "finished"; readonly summary?: string }
  | { readonly kind: "silent" };

const QUESTIONS = /<questions>([\s\S]*?)<\/questions>/;
const CREDENTIALS = /<credentials>([\s\S]*?)<\/credentials>/;

/**
 * Reads the agent's final text. A questions block asks; the completion signal
 * finishes. Plain text without either is the agent talking to the owner and
 * waiting, so it becomes a single question.
 */
export function interpretReply(text: string): Reply {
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

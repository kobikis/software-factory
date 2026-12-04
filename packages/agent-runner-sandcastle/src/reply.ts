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

/** What the agent's last turn means for its Run. */
export type Reply =
  | { readonly kind: "asked"; readonly questions: readonly AgentQuestion[]; readonly preamble?: string }
  | { readonly kind: "finished"; readonly summary?: string }
  | { readonly kind: "silent" };

const QUESTIONS = /<questions>([\s\S]*?)<\/questions>/;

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

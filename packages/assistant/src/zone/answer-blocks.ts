/**
 * The blocks the factory takes out of a Task's answer before the owner sees
 * it: facts the Assistant proposes (`<remember>`, spec #266 #260) and the
 * owner's to-dos (`<todo>`, #263), a scheduled run's tracked values
 * (`<tracked>`, #261) and a drafted Skill (`<skill>`, #264). The zone takes the same blocks out of what
 * it remembers of a Task, so memory keeps the answer as the owner saw it and
 * never a proposed fact the owner didn't keep. The answer sent to the factory
 * keeps them: the factory reads them there (assistant-facts.ts, todo-lines.ts, tracked-values.ts).
 */
const BLOCKS = /<remember>[\s\S]*?<\/remember>|<todo\b[^>]*>[\s\S]*?<\/todo>|<tracked\b[^>]*>[\s\S]*?<\/tracked>|<skill>[\s\S]*?<\/skill>/gi;
const CUT = "\u0000";

/** A Task's answer without its `<remember>`, `<todo>`, `<tracked>` and `<skill>` blocks; the answer itself when it has none. */
export function withoutAnswerBlocks(answer: string): string {
  const marked = answer.replace(BLOCKS, CUT);
  if (marked === answer) return answer;
  // A line that held only blocks goes; a block in the middle of a line just leaves it.
  const lines = marked.split("\n").flatMap((line) => {
    if (!line.includes(CUT)) return [line];
    const left = line.replaceAll(CUT, "");
    return left.trim() === "" ? [] : [left];
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

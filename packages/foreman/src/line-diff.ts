/** One line of a diff: kept, removed from the page, or added to it. */
export interface DiffLine {
  readonly kind: "same" | "removed" | "added";
  readonly text: string;
}

function lines(text: string): string[] {
  const trimmed = text.replace(/\n+$/, "");
  return trimmed === "" ? [] : trimmed.split("\n");
}

/**
 * The lines from `before` to `after`, by their longest common run of lines:
 * what both keep, then what went and what came in their place, in page
 * order. No `before` (a new page) shows the whole of `after` as added. Plain
 * values, so a Surface can show it as it is.
 */
export function lineDiff(before: string | undefined, after: string): DiffLine[] {
  const from = before === undefined ? [] : lines(before);
  const to = lines(after);
  // common[i][j]: how many lines from[i..] and to[j..] have in common, in order.
  const common: number[][] = Array.from({ length: from.length + 1 }, () => new Array<number>(to.length + 1).fill(0));
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      common[i]![j] = from[i] === to[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < from.length && j < to.length) {
    if (from[i] === to[j]) {
      diff.push({ kind: "same", text: from[i]! });
      i++;
      j++;
    } else if (common[i + 1]![j]! >= common[i]![j + 1]!) {
      diff.push({ kind: "removed", text: from[i++]! });
    } else {
      diff.push({ kind: "added", text: to[j++]! });
    }
  }
  for (; i < from.length; i++) diff.push({ kind: "removed", text: from[i]! });
  for (; j < to.length; j++) diff.push({ kind: "added", text: to[j]! });
  return diff;
}

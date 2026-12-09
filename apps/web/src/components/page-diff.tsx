import type { DiffLine } from "@software-factory/foreman";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** How each kind of line is marked: kept lines plain, removed ones −, added ones +. */
const DIFF_MARKS: Readonly<Record<DiffLine["kind"], { readonly sign: string; readonly spoken: string; readonly className: string }>> = {
  same: { sign: " ", spoken: "", className: "text-muted-foreground" },
  removed: { sign: "−", spoken: "Removed: ", className: "bg-failed/10 [&>[data-sign]]:text-failed" },
  added: { sign: "+", spoken: "Added: ", className: "bg-done/10 [&>[data-sign]]:text-done" },
};

/**
 * A page or file before and after, line by line: kept lines plain, removed
 * ones marked −, added ones +. A Brain change's page in the Inbox, and a
 * Skill's file in its update comparison.
 */
export function PageDiff({ path, lines, badges }: { path: string; lines: readonly DiffLine[]; badges?: ReactNode }) {
  return (
    <figure className="m-0 flex flex-col overflow-hidden rounded-xl border border-border-subtle bg-card">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2 font-mono text-xs text-muted-foreground">
        {path}
        {badges !== undefined && <span className="flex items-center gap-1.5 font-sans">{badges}</span>}
      </figcaption>
      {/* Focusable, so a long diff can be scrolled from the keyboard. */}
      <pre
        aria-label={`Changes to ${path}`}
        tabIndex={0}
        className="m-0 max-h-[480px] overflow-auto py-3 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {lines.map((line, index) => {
          const mark = DIFF_MARKS[line.kind];
          return (
            <span key={index} data-diff={line.kind} className={cn("block px-4 whitespace-pre-wrap", mark.className)}>
              <span data-sign aria-hidden className="select-none">
                {mark.sign}{" "}
              </span>
              {mark.spoken && <span className="sr-only">{mark.spoken}</span>}
              {line.text}
            </span>
          );
        })}
      </pre>
    </figure>
  );
}

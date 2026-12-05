import type { ReactNode } from "react";

/** A muted line of help under a card's controls. */
export function Hint({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} className="m-0 text-xs leading-relaxed text-muted-foreground">
      {children}
    </p>
  );
}

/** One numbered step of a card's setup. */
export function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-semibold">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <h3 className="m-0 text-xs font-semibold">{title}</h3>
        {children}
      </div>
    </li>
  );
}

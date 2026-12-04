import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The design system's eyebrow: the small capitalised heading over a card, a list group or a section. */
export const EYEBROW_CLASSES = "text-2xs font-semibold tracking-[0.06em] text-muted-foreground uppercase";

export function Eyebrow({
  id,
  children,
  as: As = "h2",
  className,
}: {
  id?: string;
  children: ReactNode;
  as?: "h2" | "h3" | "span";
  className?: string;
}) {
  return (
    <As id={id} className={cn("m-0", EYEBROW_CLASSES, className)}>
      {children}
    </As>
  );
}

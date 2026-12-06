import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A closed "For testing" disclosure (a native `<details>`, so it opens by
 * keyboard): where a choice that exists for trying the factory and for
 * tests waits, out of the everyday controls. `open` starts it open, for
 * while that choice is in use; the owner can open or close it either way.
 */
export function ForTestingFold({ open, className, children }: { open: boolean; className?: string; children: ReactNode }) {
  return (
    <details open={open} className={cn("group rounded-lg border border-border-subtle", className)}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        For testing
      </summary>
      <div className="flex flex-col gap-2 px-3 pb-3">{children}</div>
    </details>
  );
}

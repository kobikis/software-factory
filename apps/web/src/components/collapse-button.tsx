"use client";

import { ChevronDown, ChevronRight } from "lucide-react";

/** The chevron that collapses a card or section to its header, and expands it again: "Collapse <name>" or "Expand <name>". */
export function CollapseButton({ name, collapsed, controls, onChange }: { name: string; collapsed: boolean; controls: string; onChange: (collapsed: boolean) => void }) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      aria-controls={controls}
      aria-label={`${collapsed ? "Expand" : "Collapse"} ${name}`}
      onClick={() => onChange(!collapsed)}
      className="mt-px -ml-1 shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {collapsed ? <ChevronRight aria-hidden className="size-4" /> : <ChevronDown aria-hidden className="size-4" />}
    </button>
  );
}

"use client";

import type { ReactNode } from "react";
import { CollapseButton } from "@/components/collapse-button";
import { SECTIONS_COLLAPSED_KEY, useCollapsed } from "@/hooks/use-collapsed";

/**
 * A Settings section (see SettingsSection) the owner can collapse to its name
 * and what it governs, remembered in this browser by its `id`.
 */
export function CollapsibleSettingsSection({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  const [collapsed, setCollapsed] = useCollapsed(SECTIONS_COLLAPSED_KEY, id);
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className="grid scroll-mt-4 gap-4 rounded-xl border border-border-subtle bg-card p-5 md:grid-cols-[200px_minmax(0,1fr)] md:gap-8"
    >
      <div className="flex items-start gap-1.5">
        <CollapseButton name={title} collapsed={collapsed} controls={`${id}-body`} onChange={setCollapsed} />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={`${id}-heading`} className="m-0 text-sm font-semibold">
            {title}
          </h2>
          {description !== undefined && <p className="m-0 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
      </div>
      <div id={`${id}-body`} hidden={collapsed} className="flex min-w-0 flex-col gap-4">
        {children}
      </div>
    </section>
  );
}

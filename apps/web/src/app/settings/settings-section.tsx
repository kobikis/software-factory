import type { ReactNode } from "react";

/** One section of a Settings page: its name and what it governs on the left, its fields on the right. Its `id` is its anchor. */
export function SettingsSection({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className="grid scroll-mt-4 gap-4 rounded-xl border border-border-subtle bg-card p-5 md:grid-cols-[200px_minmax(0,1fr)] md:gap-8"
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-heading`} className="m-0 text-sm font-semibold">
          {title}
        </h2>
        {description !== undefined && <p className="m-0 text-xs leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </section>
  );
}

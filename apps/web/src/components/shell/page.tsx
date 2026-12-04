import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A page inside the app shell: its `<main>`, a title bar (the mockup's page
 * header: the page's one `<h1>`, an optional muted summary beside it, and
 * actions on the right), then the body with the shell's gutters.
 *
 *   <Page title="Orders" summary="4 open" actions={<Button>New Order</Button>}>…</Page>
 */
export function Page({
  title,
  summary,
  actions,
  className,
  children,
}: {
  title: ReactNode;
  summary?: ReactNode;
  actions?: ReactNode;
  /** For the body. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <main className="max-w-none min-w-0 p-0">
      <PageHeader title={title} summary={summary} actions={actions} />
      <div className={cn("px-4 py-6 md:px-gutter", className)}>{children}</div>
    </main>
  );
}

/** The title bar alone, for a page that lays out its own `<main>`. */
export function PageHeader({ title, summary, actions }: { title: ReactNode; summary?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-[18px] md:px-gutter">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1">
        <h1 className="m-0 text-xl font-semibold">{title}</h1>
        {summary !== undefined && <span className="text-[12.5px] text-muted-foreground">{summary}</span>}
      </div>
      {actions !== undefined && <div className="flex items-center gap-2.5">{actions}</div>}
    </header>
  );
}

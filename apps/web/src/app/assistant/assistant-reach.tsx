"use client";

import { assistantReachSummary } from "@software-factory/foreman/client";
import { ShieldCheck } from "lucide-react";
import { useForemanOrders } from "@/hooks/use-foreman";

/** What the Assistant can do, naming the MCP connections it reaches mail, the calendar and other services through (spec #225). */
export function AssistantReach() {
  const { mcpConnections } = useForemanOrders();
  const { status, hint } = assistantReachSummary(mcpConnections);

  return (
    <section
      aria-label="What the Assistant can do"
      className="flex gap-2.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3 text-xs leading-relaxed text-muted-foreground"
    >
      <ShieldCheck aria-hidden className="mt-px size-4 shrink-0 text-done" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="m-0">
          It can look things up on the web, but can&apos;t run anything, reach your repos or send anything. Whatever it proposes waits for you
          in the Inbox.
        </p>
        <p className="m-0">
          <strong className="font-semibold text-foreground">{status}</strong>
          {hint && <span className="block">{hint}</span>}
        </p>
      </div>
    </section>
  );
}

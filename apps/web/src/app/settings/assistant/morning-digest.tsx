"use client";

import { useId, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { cn } from "@/lib/utils";
import { sendCommand } from "../../send-command";

/**
 * The morning digest's switch: on, the Assistant sends its digest at 08:00 on
 * weekdays; off, that heartbeat is a plain check-in, and urgent news still
 * comes. A Setting (`morningDigest`), like the factory's own.
 */
export function MorningDigest() {
  const id = useId();
  const { settings } = useForemanOrders();
  const [sending, setSending] = useState(false);
  if (settings === undefined) return <Skeleton role="status" aria-busy="true" aria-label="Loading the morning digest" className="h-10 rounded-lg" />;
  const on = settings.morningDigest;
  async function toggle() {
    setSending(true);
    await sendCommand({ type: "UpdateSettings", settings: { morningDigest: !on }, from: "ui" });
    setSending(false);
  }
  return (
    <div className="flex items-start gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-note`}
        disabled={sending}
        onClick={toggle}
        className={cn(
          "relative mt-px inline-flex h-5 w-9 flex-none items-center rounded-full border border-border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          on ? "bg-primary" : "bg-muted",
        )}
      >
        <span aria-hidden className={cn("block size-4 rounded-full bg-background shadow-sm transition-transform", on ? "translate-x-4" : "translate-x-0.5")} />
      </button>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-label`} className="text-xs font-medium">
          Send the morning digest
        </span>
        <span id={`${id}-note`} className="text-xs leading-relaxed text-muted-foreground">
          {on
            ? "At 08:00 on weekdays the Assistant sends your calendar and unread mail (through your MCP connections) and GitHub notifications to your Slack DM and the Assistant page."
            : "No digest. The Assistant still checks in every 30 minutes and tells you when something is urgent."}
        </span>
      </div>
    </div>
  );
}

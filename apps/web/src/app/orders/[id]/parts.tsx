import type { OrderPhase, RunLogEntry, RunView, TicketProgress } from "@software-factory/foreman";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A card on the Order page, as in the mockup: hairline border, card surface, 12px radius. */
export function Card({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("rounded-xl border border-border-subtle bg-card", className)} {...props}>
      {children}
    </div>
  );
}

/** The small capitalised label over a rail card or a wave. */
export function Eyebrow({ id, children, as: As = "h2" }: { id?: string; children: ReactNode; as?: "h2" | "h3" | "span" }) {
  return (
    <As id={id} className="m-0 text-2xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">
      {children}
    </As>
  );
}

/** A thin bar showing a share, with its value for assistive tech. */
export function Meter({ label, share, valueText, tone = "bg-primary" }: { label: string; share: number; valueText: string; tone?: string }) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={valueText}
      className="h-1.5 overflow-hidden rounded-full bg-border"
    >
      <div className={cn("h-1.5", tone)} style={{ width: `${percent}%` }} />
    </div>
  );
}

/** Each phase's state colour: amber when it waits on the owner, purple while grilling, blue while working, green when done. */
const PHASE_TONES: Readonly<Record<OrderPhase, string>> = {
  Intake: "text-working bg-working/12",
  Onboarding: "text-working bg-working/12",
  Grilling: "text-grilling bg-grilling/12",
  SpecGate: "text-needs-you bg-needs-you/12",
  Ticketing: "text-working bg-working/12",
  Building: "text-working bg-working/12",
  Paused: "text-needs-you bg-needs-you/12",
  Verifying: "text-working bg-working/12",
  MergeGate: "text-needs-you bg-needs-you/12",
  Retro: "text-done bg-done/12",
  Closed: "text-done bg-done/12",
  Abandoned: "text-muted-foreground bg-muted",
};

export function PhaseBadge({ phase }: { phase: OrderPhase }) {
  return (
    <span data-testid="order-phase" className={cn("flex h-[22px] items-center rounded-md px-2 font-medium", PHASE_TONES[phase])}>
      {phase}
    </span>
  );
}

export const TICKET_TONES: Readonly<Record<TicketProgress, { readonly text: string; readonly border: string }>> = {
  Blocked: { text: "text-muted-foreground", border: "border-border-subtle" },
  Ready: { text: "text-foreground", border: "border-border-subtle" },
  Running: { text: "text-working", border: "border-working/45" },
  InReview: { text: "text-grilling", border: "border-grilling/45" },
  NeedsInfo: { text: "text-needs-you", border: "border-needs-you/45" },
  Retrying: { text: "text-needs-you", border: "border-border-subtle" },
  Done: { text: "text-done", border: "border-border-subtle" },
  Failed: { text: "text-failed", border: "border-failed/45" },
  Stopped: { text: "text-muted-foreground", border: "border-border-subtle" },
};

export const RUN_STATUS_TONES: Readonly<Record<RunView["status"], string>> = {
  Running: "text-working",
  WaitingOnOwner: "text-needs-you",
  Finished: "text-done",
  Failed: "text-failed",
  Interrupted: "text-needs-you",
  SandboxFailed: "text-needs-you",
  Stopped: "text-muted-foreground",
};

export const LOG_TONES: Readonly<Record<RunLogEntry["tone"], string>> = {
  text: "text-foreground",
  tool: "text-working",
  done: "text-done",
  failed: "text-failed",
  warning: "text-needs-you",
  muted: "text-muted-foreground",
};

/** Re-renders every `everyMs`, so durations and times stay right. */
export function useNow(everyMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** "14:43:58", in the viewer's time zone. */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
}

/** "today 14:15", or "3 Dec, 14:15" on another day. */
export function whenText(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (at.toDateString() === now.toDateString()) return `today ${time}`;
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}

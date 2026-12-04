import type { OrderPhase } from "@software-factory/foreman";
import { clockTime, ORDER_PHASE_LABELS } from "@software-factory/foreman/client";
import { useEffect, useState } from "react";
import { PHASE_TONES, TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";

/** A card on the Order page, as in the mockup: hairline border, card surface, 12px radius. */
export function Card({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div className={cn("rounded-xl border border-border-subtle bg-card", className)} {...props}>
      {children}
    </div>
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

/** The phase in the words every Surface uses (a Retro and a Closed Order both read "Merged"); `data-phase` holds the phase itself. */
export function PhaseBadge({ phase }: { phase: OrderPhase }) {
  const tone = TONE_CLASSES[PHASE_TONES[phase]];
  return (
    <span data-testid="order-phase" data-phase={phase} className={cn("flex h-[22px] items-center rounded-md px-2 font-medium", tone.text, tone.tint)}>
      {ORDER_PHASE_LABELS[phase]}
    </span>
  );
}

/** Re-renders every `everyMs`, so durations and times stay right. */
export function useNow(everyMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** "today 14:15", or "3 Dec, 14:15" on another day. */
export function whenText(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = clockTime(at);
  if (at.toDateString() === now.toDateString()) return `today ${time}`;
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}

"use client";

import { clockTime, drainText } from "@software-factory/foreman/client";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useForemanOrders } from "@/hooks/use-foreman";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";
import { SettingsSection } from "./settings-section";

/**
 * Factory settings → Restart (spec #175 change 9): Restart when idle sends
 * Drain, so no new Run or Assistant Task starts and the factory restarts once
 * the work in flight is done; while it drains, the section says what it waits
 * for, with Cancel (CancelDrain). Offered only under the always-on service,
 * where launchd starts the factory again.
 */
export function RestartWhenIdle({ underService }: { underService: boolean }) {
  const { drain } = useForemanOrders();
  const [sending, setSending] = useState(false);

  async function send(type: "Drain" | "CancelDrain") {
    setSending(true);
    await sendCommand({ type, from: "ui" });
    setSending(false);
  }

  return (
    <SettingsSection
      id="restart"
      title="Restart"
      description="Restart the factory without cutting off Runs, e.g. to deploy a fix. Also from a shell: npm run restart:drain."
    >
      {drain ? (
        <div
          role="status"
          aria-label={drain.restarting ? "Restarting" : "Draining"}
          className={cn("flex flex-col gap-2 rounded-lg border p-3", TONE_CLASSES.needsYou.border, TONE_CLASSES.needsYou.tint)}
        >
          <p className={cn("m-0 flex items-center gap-2 text-sm font-medium", TONE_CLASSES.needsYou.text)}>
            <RotateCw aria-hidden className="size-3.5 shrink-0" />
            {drain.restarting ? "Restarting" : `Draining since ${clockTime(drain.since)}`}
          </p>
          <p data-testid="drain-text" className="m-0 text-xs leading-relaxed text-muted-foreground">
            {drainText(drain)} No new Run or Assistant Task starts meanwhile.
          </p>
          {!drain.restarting && (
            <div>
              <Button type="button" size="sm" variant="outline" disabled={sending} onClick={() => send("CancelDrain")}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      ) : underService ? (
        <div className="flex flex-col items-start gap-2">
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
            No new Run or Assistant Task starts; the ones at work finish. Then the factory restarts, and its Orders carry on where they stopped.
          </p>
          <Button type="button" size="sm" disabled={sending} onClick={() => send("Drain")}>
            Restart when idle
          </Button>
        </div>
      ) : (
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          The factory isn&apos;t running as the always-on service, so it can&apos;t restart itself (README, “The always-on service”).
        </p>
      )}
    </SettingsSection>
  );
}

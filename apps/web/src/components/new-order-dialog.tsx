"use client";

import type { CommandResult, StartOrder } from "@software-factory/foreman";
import { usd } from "@software-factory/foreman/client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { sendCommand } from "@/app/send-command";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SendKeysHint } from "@/components/send-keys-hint";
import { TargetRepoFields } from "@/components/target-repo-fields";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useForemanOrders } from "@/hooks/use-foreman";
import { useShortcut } from "@/hooks/use-shortcuts";
import { submitOnEnter } from "@/lib/field-submit";
import { onNewOrderRequested, parseCostCap, typedTargetRepos } from "@/lib/new-order";
import { ariaKeyShortcuts, keyHints, SHORTCUTS } from "@/lib/shortcuts";

/** How long the dialog waits for the new Order to arrive on the event stream before going to its page anyway. */
const ARRIVAL_TIMEOUT_MS = 3000;

/**
 * The New Order dialog, on every page of the shell. It opens from the Orders
 * page's button, the N shortcut, or `openNewOrder()` (the command menu). Starting
 * sends StartOrder (then SetOrderCap when a cap was given) and goes to the new
 * Order's page once the event stream has brought it.
 */
export function NewOrderDialog() {
  const [open, setOpen] = useState(false);

  useEffect(() => onNewOrderRequested(() => setOpen(true)), []);
  useShortcut(SHORTCUTS.newOrder, () => setOpen(true));

  const close = useCallback(() => setOpen(false), []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {open && <NewOrderForm onDone={close} />}
    </Dialog>
  );
}

function NewOrderForm({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const { orders, settings } = useForemanOrders();
  const [request, setRequest] = useState("");
  const [targetRepos, setTargetRepos] = useState<string[]>([""]);
  const [costCap, setCostCap] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [started, setStarted] = useState<{ orderId: string; capUsd?: number } | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);

  // Go to the new Order once the event stream has it (with its cap), so its page never says there's no such Order.
  const arrived = started !== undefined && orders.some((order) => order.id === started.orderId && (started.capUsd === undefined || order.costCapUsd === started.capUsd));
  useEffect(() => {
    if (!started) return;
    const go = () => {
      onDone();
      router.push(`/orders/${started.orderId}`);
    };
    if (arrived) return go();
    const timer = setTimeout(go, ARRIVAL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [started, arrived, onDone, router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setError(null);
    const cap = parseCostCap(costCap);
    if (!cap.ok) {
      setError(cap.error);
      return;
    }
    setSending(true);
    const result = (await sendCommand({ type: "StartOrder", request, ...typedTargetRepos(targetRepos) })) as CommandResult<StartOrder>;
    if (!result.ok) {
      setError(result.error);
      setSending(false);
      return;
    }
    const { orderId } = result;
    const capped = cap.capUsd !== undefined && (await sendCommand({ type: "SetOrderCap", orderId, capUsd: cap.capUsd, from: "ui" })).ok;
    setStarted(capped && cap.capUsd !== undefined ? { orderId, capUsd: cap.capUsd } : { orderId });
  }

  return (
    <DialogContent className="top-[120px] translate-y-0 gap-0 overflow-hidden rounded-[14px] border-border bg-popover p-0 sm:max-w-[560px]">
      {/* ↵ starts the Order from any field; in the request, ⇧↵ or Ctrl+↵ starts a new line. */}
      <form ref={form} onSubmit={submit} noValidate>
        <DialogHeader className="border-b border-border-subtle px-[18px] py-4">
          <DialogTitle className="text-base font-semibold">New Order</DialogTitle>
          <DialogDescription className="sr-only">Say what to build and where; the PM grills you on it before anything is built.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3.5 p-[18px]">
          <Label className="text-xs">
            What should the factory build?
            <Textarea
              rows={4}
              value={request}
              onChange={(e) => setRequest(e.target.value)}
              onKeyDown={submitOnEnter}
              aria-describedby="new-order-request-hint"
              className="resize-y"
              autoFocus
            />
          </Label>
          <SendKeysHint id="new-order-request-hint" className="-mt-1.5" />
          <TargetRepoFields repos={targetRepos} onChange={setTargetRepos} preview labelClassName="text-xs" inputClassName="h-9" />
          <Label className="flex-row items-center justify-between gap-3 text-xs">
            Cost cap for this Order
            <Input
              value={costCap}
              onChange={(e) => setCostCap(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              placeholder={settings ? usd(settings.orderCapUsd) : "$20.00"}
              className="h-8 w-[100px] text-right"
            />
          </Label>
          {error && (
            <p role="alert" className="m-0 text-xs text-failed">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="flex-row items-center justify-between border-t border-border-subtle px-[18px] py-3.5 sm:justify-between">
          <span className="text-xs text-muted-foreground">Grilling starts now. Empty cap: the default from Settings.</span>
          <Button type="submit" disabled={sending} aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.chatSend.keys)}>
            Start Order
            <kbd aria-hidden className="font-mono text-2xs opacity-70">
              {keyHints(SHORTCUTS.chatSend.keys)}
            </kbd>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

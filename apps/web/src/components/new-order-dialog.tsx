"use client";

import type { CommandResult, StartOrder, TargetRepoChoice } from "@software-factory/foreman";
import { usd } from "@software-factory/foreman/client";
import { CircleAlert, Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { sendCommand } from "@/app/send-command";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useForemanOrders } from "@/hooks/use-foreman";
import { isNewOrderKey, onNewOrderRequested, parseCostCap } from "@/lib/new-order";
import { cn } from "@/lib/utils";

/** How long the dialog waits after the owner stops typing before it asks what the Target Repo resolves to. */
const PREVIEW_DELAY_MS = 300;

/** How long the dialog waits for the new Order to arrive on the event stream before going to its page anyway. */
const ARRIVAL_TIMEOUT_MS = 3000;

/**
 * What the typed Target Repo resolves to, asked of the Foreman
 * (`GET /api/target-repo`) once the owner pauses typing: undefined while
 * there is nothing to show.
 */
function useTargetRepoPreview(input: string): TargetRepoChoice | undefined {
  const [preview, setPreview] = useState<{ input: string; choice: TargetRepoChoice } | undefined>(undefined);
  useEffect(() => {
    const typed = input.trim();
    if (typed === "") return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/target-repo?${new URLSearchParams({ input: typed })}`);
        const choice = (await response.json()) as TargetRepoChoice;
        if (current) setPreview({ input: typed, choice });
      } catch {
        // No preview: starting the Order still says what's wrong.
      }
    }, PREVIEW_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [input]);
  return preview !== undefined && preview.input === input.trim() ? preview.choice : undefined;
}

/**
 * The New Order dialog, on every page of the shell. It opens from the Orders
 * page's button, the N key outside a field, or `openNewOrder()`. Starting
 * sends StartOrder (then SetOrderCap when a cap was given) and goes to the new
 * Order's page once the event stream has brought it.
 */
export function NewOrderDialog() {
  const [open, setOpen] = useState(false);

  useEffect(() => onNewOrderRequested(() => setOpen(true)), []);
  useEffect(() => {
    // The N shortcut. #53 moves it into the shared shortcut registry.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isNewOrderKey(event) || document.querySelector("[role=dialog]")) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
  const [targetRepo, setTargetRepo] = useState("");
  const [costCap, setCostCap] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [started, setStarted] = useState<{ orderId: string; capUsd?: number } | undefined>(undefined);
  const preview = useTargetRepoPreview(targetRepo);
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
    const result = (await sendCommand({ type: "StartOrder", request, targetRepo })) as CommandResult<StartOrder>;
    if (!result.ok) {
      setError(result.error);
      setSending(false);
      return;
    }
    const { orderId } = result;
    const capped = cap.capUsd !== undefined && (await sendCommand({ type: "SetOrderCap", orderId, capUsd: cap.capUsd, from: "ui" })).ok;
    setStarted(capped && cap.capUsd !== undefined ? { orderId, capUsd: cap.capUsd } : { orderId });
  }

  // ⌘↵ or Ctrl+↵ starts the Order from any field.
  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.current?.requestSubmit();
    }
  }

  const fieldClass =
    "rounded-lg border border-input bg-background px-3 text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none";

  return (
    <DialogContent className="top-[120px] translate-y-0 gap-0 overflow-hidden rounded-[14px] border-border bg-popover p-0 sm:max-w-[560px]">
      <form ref={form} onSubmit={submit} onKeyDown={onKeyDown} noValidate>
        <DialogHeader className="border-b border-border-subtle px-[18px] py-4">
          <DialogTitle className="text-[15px] font-semibold">New Order</DialogTitle>
          <DialogDescription className="sr-only">Say what to build and where; the PM grills you on it before anything is built.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3.5 p-[18px]">
          <label className="flex flex-col gap-1.5 text-[12.5px] text-muted-foreground">
            What should the factory build?
            <textarea
              rows={4}
              value={request}
              onChange={(e) => setRequest(e.target.value)}
              className={cn(fieldClass, "resize-y py-2.5 text-base")}
              autoFocus
            />
          </label>
          <label className="flex flex-col gap-1.5 text-[12.5px] text-muted-foreground">
            Target Repo
            <input
              value={targetRepo}
              onChange={(e) => setTargetRepo(e.target.value)}
              placeholder="owner/name or ~/path/to/repo"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="target-repo-preview"
              className={cn(fieldClass, "h-9 font-mono text-sm")}
            />
          </label>
          <p
            id="target-repo-preview"
            data-testid="target-repo-preview"
            aria-live="polite"
            className={cn("m-0 flex min-h-5 items-center gap-2 text-[12.5px]", preview?.ok ? "text-done" : "text-failed")}
          >
            {preview !== undefined && (preview.ok ? <Check aria-hidden className="size-3.5" /> : <CircleAlert aria-hidden className="size-3.5" />)}
            {preview === undefined ? "" : preview.ok ? `→ ${preview.targetRepo}` : preview.error}
          </p>
          <label className="flex items-center justify-between gap-3 text-[12.5px] text-muted-foreground">
            Cost cap for this Order
            <input
              value={costCap}
              onChange={(e) => setCostCap(e.target.value)}
              inputMode="decimal"
              autoComplete="off"
              placeholder={settings ? usd(settings.orderCapUsd) : "$20.00"}
              className={cn(fieldClass, "h-8 w-[100px] text-right text-sm")}
            />
          </label>
          {error && (
            <p role="alert" className="m-0 text-[12.5px] text-failed">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="flex-row items-center justify-between border-t border-border-subtle px-[18px] py-3.5 sm:justify-between">
          <span className="text-xs text-muted-foreground">Grilling starts now. Empty cap: the default from Settings.</span>
          <Button type="submit" disabled={sending} aria-keyshortcuts="Meta+Enter Control+Enter">
            Start Order
            <kbd aria-hidden className="font-mono text-2xs opacity-70">
              ⌘↵
            </kbd>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

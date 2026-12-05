"use client";

import { Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { sendCommand } from "@/app/send-command";

/**
 * Delete for a finished or abandoned Order (README "Deleting an Order"): a
 * button that opens the confirmation, which sends DeleteOrder. Shown only for
 * Orders that aren't open; the Foreman refuses the rest anyway. `trigger`
 * picks the Order page's full button or a board row's small icon button.
 */
export function DeleteOrderButton({
  orderId,
  trigger,
  onDeleted,
  className,
}: {
  orderId: string;
  trigger: "button" | "icon";
  /** After the Foreman deleted it, e.g. to leave the Order's page. */
  onDeleted?: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setSending(true);
    const result = await sendCommand({ type: "DeleteOrder", orderId, from: "ui" });
    setSending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setOpen(false);
    onDeleted?.();
  }

  const triggerButton: ReactNode =
    trigger === "icon" ? (
      <Button variant="ghost" size="icon-sm" aria-label="Delete Order" title="Delete Order" className={cn("text-muted-foreground hover:text-failed", className)}>
        <Trash2 aria-hidden />
      </Button>
    ) : (
      <Button
        variant="outline"
        className={cn("h-[34px] border-failed/40 bg-transparent text-failed hover:bg-failed/10 hover:text-failed dark:bg-transparent", className)}
      >
        <Trash2 aria-hidden />
        Delete Order
      </Button>
    );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <DialogTrigger asChild>{triggerButton}</DialogTrigger>
      <DialogContent>
        <DialogTitle>Delete this Order?</DialogTitle>
        <DialogDescription>It disappears from the factory; its PRs, issues and branches on GitHub stay. This can&apos;t be undone.</DialogDescription>
        {error && (
          <p role="alert" className="m-0 text-sm text-failed">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Keep it</Button>
          </DialogClose>
          <Button variant="destructive" disabled={sending} onClick={remove}>
            Yes, delete it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

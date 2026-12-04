"use client";

import type { OrderView } from "@software-factory/foreman";
import { usd } from "@software-factory/foreman/client";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { sendCommand } from "../../send-command";

/** Set cap: a dialog that sends `SetOrderCap`. Raising the cap past what the Order spent lifts its hold. */
export function SetCapButton({ order }: { order: OrderView }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(String(order.costCapUsd));
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "SetOrderCap", orderId: order.id, capUsd: Number(value), from: "ui" });
    setSending(false);
    if (result.ok) setOpen(false);
    else setError(result.error);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setValue(String(order.costCapUsd));
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 rounded-lg border-input bg-transparent text-[12.5px] dark:bg-transparent">
          Set cap
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} aria-label="Set the Order's cap" className="flex flex-col gap-4">
          <DialogTitle>Set the Order&apos;s cap</DialogTitle>
          <DialogDescription>
            It has spent {usd(order.cost.total.estimatedUsd)}. At its cap it starts no new Runs until you continue it.
          </DialogDescription>
          <label className="flex flex-col gap-1.5 text-sm">
            Order cap ($)
            <input
              type="number"
              step="any"
              min="0"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              className="h-9 rounded-lg border border-input bg-background px-3 text-foreground"
            />
          </label>
          {error && (
            <p role="alert" className="m-0 text-sm text-failed">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={sending}>
              Set cap
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

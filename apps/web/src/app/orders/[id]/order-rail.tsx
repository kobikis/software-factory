"use client";

import type { InboxItem, OrderView } from "@software-factory/foreman";
import { decisionLabels, INBOX_RESOLUTION, isDeletableOrder, isOpenOrder, orderCapUse, orderWaitingOn, plural, ticketProgress, usd } from "@software-factory/foreman/client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { DeleteOrderButton } from "@/components/delete-order-dialog";
import { Eyebrow } from "@/components/eyebrow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { SidePanel } from "@/components/resizable-panel";
import { useForemanOrders } from "@/hooks/use-foreman";
import { inboxItemHref } from "@/lib/inbox-href";
import { PANELS } from "@/lib/panels";
import { SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { sendCommand } from "../../send-command";
import { Card, Meter } from "./parts";

/**
 * The right rail: what the Order waits on (with the owner's action), its
 * progress, and Abandon (or Delete, once it is finished or abandoned). Resizable and collapsible on wide screens; collapsed,
 * its strip still shows when the owner is needed.
 */
export function OrderRail({ order }: { order: OrderView }) {
  const router = useRouter();
  return (
    <SidePanel
      panel={PANELS.orderRail}
      shortcut={SHORTCUTS.orderRailToggle}
      label="What happens next"
      className="max-w-full flex-[1_1_280px] md:max-w-[340px]"
      contentClassName="gap-3.5"
      strip={<NeededBadge order={order} />}
    >
      <WaitingOn order={order} />
      <Progress order={order} />
      {isOpenOrder(order) && <AbandonButton orderId={order.id} />}
      {isDeletableOrder(order) && <DeleteOrderButton orderId={order.id} trigger="button" onDeleted={() => router.push("/")} />}
    </SidePanel>
  );
}

/** On the collapsed rail's strip: a badge when the Order waits on the owner, leading to where they answer. */
function NeededBadge({ order }: { order: OrderView }) {
  const { inbox } = useForemanOrders();
  const pathname = usePathname();
  const waiting = orderWaitingOn(order, inbox);
  if (waiting.on !== "owner") return null;
  return (
    <Link
      href={waiting.item ? inboxItemHref(waiting.item.id) : `${pathname}?tab=overview#reply`}
      title={waiting.title}
      className="flex h-5 min-w-5 items-center justify-center rounded-full bg-needs-you px-1.5 text-2xs font-bold text-on-state no-underline"
    >
      <span aria-hidden>{waiting.more + 1}</span>
      <span className="sr-only">Needs you: {waiting.title}</span>
    </Link>
  );
}

function WaitingOn({ order }: { order: OrderView }) {
  const { inbox } = useForemanOrders();
  const pathname = usePathname();
  const waiting = orderWaitingOn(order, inbox);
  return (
    <Card className={cn("p-4", waiting.on === "owner" && "border-needs-you/45")}>
      <section aria-labelledby="waiting-on-heading" data-testid="waiting-on" className="flex flex-col gap-2.5">
        <Eyebrow id="waiting-on-heading">Waiting on</Eyebrow>
        <span className={cn("font-semibold", waiting.on === "owner" && "text-needs-you")}>
          {waiting.on === "owner" && <span className="sr-only">You: </span>}
          {waiting.title}
        </span>
        <span className="text-xs leading-normal text-muted-foreground">{waiting.reason}</span>
        {waiting.on === "owner" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {waiting.item && INLINE_DECISIONS.has(INBOX_RESOLUTION[waiting.item.kind]) && <ApproveButton item={waiting.item} />}
            {waiting.answerHere && (
              <Link href={`${pathname}?tab=overview#reply`} className="text-xs text-link">
                Answer in the conversation
              </Link>
            )}
            {waiting.item && (
              <Link href={inboxItemHref(waiting.item.id)} className="text-xs text-link">
                Open in the Inbox
              </Link>
            )}
          </div>
        )}
        {waiting.more > 0 && (
          <span className="text-xs text-muted-foreground">
            {plural(waiting.more, "more item", "more items")} {waiting.more === 1 ? "waits" : "wait"} in the <Link href="/inbox">Inbox</Link>.
          </span>
        )}
      </section>
    </Card>
  );
}

/**
 * The item kinds whose approval is one plain choice, so the rail offers it
 * inline. Answers, the merge Gate (it shows Checks and evidence first) and an
 * Order suggestion (it can be rewritten) are decided in the Inbox; so is any rejection.
 */
const INLINE_DECISIONS: ReadonlySet<string> = new Set(["choose", "decideWithComment"]);

/** Approves the item from the rail; a refusal (a Resume Claude still refuses, say) shows under it, where it was pressed. */
function ApproveButton({ item }: { item: InboxItem }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (item.kind === "Question" || item.kind === "SeamCheck") return null;
  const label = decisionLabels(item).approve;
  return (
    <>
      <Button
        size="sm"
        disabled={sending}
        onClick={async () => {
          setSending(true);
          setError(null);
          const result = await sendCommand({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });
          setSending(false);
          if (!result.ok) setError(result.error);
        }}
      >
        {label}
      </Button>
      {error !== null && (
        <p role="alert" className="m-0 basis-full text-xs leading-normal text-failed">
          {error}
        </p>
      )}
    </>
  );
}

function Progress({ order }: { order: OrderView }) {
  const { done, total } = ticketProgress(order);
  const cap = orderCapUse(order);
  return (
    <Card className="p-4">
      <section aria-labelledby="progress-heading" className="flex flex-col gap-3">
        <Eyebrow id="progress-heading">Progress</Eyebrow>
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">Tickets</span>
          <span data-testid="tickets-progress">{total === 0 ? "None yet" : `${done} of ${total} done`}</span>
        </div>
        <Meter label="Tickets done" share={total === 0 ? 0 : done / total} valueText={`${done} of ${total}`} tone="bg-working" />
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">Cost</span>
          <span className="tabular-nums">
            {usd(cap.costUsd)} / {usd(cap.capUsd)}
          </span>
        </div>
        <Meter
          label="Share of the Order's cap spent"
          share={cap.share}
          valueText={`${usd(cap.costUsd)} of ${usd(cap.capUsd)}`}
          tone={cap.reached ? "bg-failed" : "bg-primary"}
        />
        <div className="flex flex-wrap justify-between gap-x-2 gap-y-1">
          <span className="text-muted-foreground">{order.targetRepos.length > 1 ? "Integration Branches" : "Integration Branch"}</span>
          <span className="min-w-0 font-mono text-2xs break-all">{order.integrationBranch ?? "Not cut yet"}</span>
          {order.integrationBranch !== undefined && order.targetRepos.length > 1 && (
            <span className="w-full text-2xs text-muted-foreground" data-testid="integration-branch-repos">
              One in each of its {order.targetRepos.length} Target Repos, by that name
            </span>
          )}
        </div>
        {order.dossier && (
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Record in the Brain</span>
            <Link href={`/brain/${order.dossier}`} className="text-link">
              Dossier
            </Link>
          </div>
        )}
      </section>
    </Card>
  );
}

function AbandonButton({ orderId }: { orderId: string }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function abandon() {
    const result = await sendCommand({ type: "AbandonOrder", orderId, from: "ui" });
    if (result.ok) setOpen(false);
    else setError(result.error);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-[34px] border-failed/40 bg-transparent text-failed hover:bg-failed/10 hover:text-failed dark:bg-transparent">
          Abandon Order
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Abandon this Order?</DialogTitle>
        <DialogDescription>It stops the Order and its working Runs for good. This can't be undone.</DialogDescription>
        {error && (
          <p role="alert" className="m-0 text-sm text-failed">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Keep it</Button>
          </DialogClose>
          <Button variant="destructive" onClick={abandon}>
            Yes, abandon it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

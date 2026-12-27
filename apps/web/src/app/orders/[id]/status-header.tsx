"use client";

import type { OrderView } from "@software-factory/foreman";
import { durationText, isOpenOrder, newRunsStatus, orderStatus, ticketName, type StatusWait } from "@software-factory/foreman/client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useForemanOrders } from "@/hooks/use-foreman";
import { inboxItemHref } from "@/lib/inbox-href";
import { cn } from "@/lib/utils";
import { useNow } from "./parts";

/**
 * The Order's status at a glance, at the top of its page (spec #175): the
 * Runs at work now and the repos whose Readiness check isn't over, what waits
 * on the owner (each with its age and a link to where it is answered), and
 * the Tickets next, each with what it waits for.
 * The words come from the Foreman's `orderStatus`. An Order that is over has none.
 */
export function StatusHeader({ order }: { order: OrderView }) {
  const { inbox, orders, costs, settings, drain } = useForemanOrders();
  const now = useNow(30_000);
  if (!isOpenOrder(order)) return null;
  const newRuns = costs && settings ? newRunsStatus({ settings, orders, costs, now, drain }) : undefined;
  const status = orderStatus(order, inbox, now, newRuns);
  return (
    <section aria-label="Status" data-testid="order-status" className="grid gap-x-6 gap-y-3 text-xs sm:grid-cols-3">
      <Column title="Now" empty="Nothing is working.">
        {[
          ...status.now.map((run) => (
            <li key={run.runId}>
              <span className="font-medium text-foreground">{run.name}</span>
              {run.pass && <span className="text-muted-foreground"> · {run.pass}</span>}
              <span className="text-muted-foreground"> · working for {durationText(run.forMs)}</span>
            </li>
          )),
          ...status.checking.map((targetRepo) => (
            <li key={targetRepo} className="wrap-anywhere">
              <span className="font-medium text-foreground">Readiness check of {targetRepo}</span>
              <span className="text-muted-foreground"> · Building waits for it</span>
            </li>
          )),
        ]}
      </Column>
      <Column title="Waiting on you" empty="Nothing." needsYou={status.waitingOnYou.length > 0}>
        {status.waitingOnYou.map((wait) => (
          <li key={wait.itemId ?? wait.kind}>
            <WaitLink wait={wait} />
            <span className="text-muted-foreground"> · waiting {durationText(wait.forMs)}</span>
            {wait.blocks && <span className="text-needs-you"> · {wait.blocks}</span>}
          </li>
        ))}
      </Column>
      <Column title="Next" empty="No Ticket waits to start.">
        {status.next.map((ticket) => (
          <li key={ticket.ticketId}>
            <span className="font-medium text-foreground">
              {ticketName(order, ticket.ticketId)} {ticket.title}
            </span>
            <span className="text-muted-foreground"> · {ticket.blockedOn}</span>
          </li>
        ))}
      </Column>
    </section>
  );
}

function Column({ title, empty, needsYou = false, children }: { title: string; empty: string; needsYou?: boolean; children: React.ReactNode[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h2 className={cn("m-0 text-2xs font-semibold tracking-wide text-muted-foreground uppercase", needsYou && "text-needs-you")}>{title}</h2>
      {children.length === 0 ? (
        <p className="m-0 text-muted-foreground">{empty}</p>
      ) : (
        <ul aria-label={title} className="m-0 flex list-none flex-col gap-1 p-0 leading-normal">
          {children}
        </ul>
      )}
    </div>
  );
}

/** An Inbox item links to it in the Inbox; a grilling round to the Order's own reply box. */
function WaitLink({ wait }: { wait: StatusWait }) {
  const pathname = usePathname();
  const href = wait.itemId === undefined ? `${pathname}?tab=overview#reply` : inboxItemHref(wait.itemId);
  return (
    <Link href={href} className="font-medium text-link">
      {wait.kind}: {wait.title}
    </Link>
  );
}

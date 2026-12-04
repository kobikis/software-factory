"use client";

import type { OrderView } from "@software-factory/foreman";
import { isOpenOrder, newRunsStatus, orderOrigin, orderPhaseSteps, tokenCount, usd } from "@software-factory/foreman/client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useForemanOrders } from "@/hooks/use-foreman";
import { showToast } from "@/lib/show-toast";
import { cn } from "@/lib/utils";
import { TargetRepo } from "../../target-repo";
import { CostTab } from "./cost-tab";
import { EvidenceTab } from "./evidence-tab";
import { OrderRail } from "./order-rail";
import { ORDER_TABS, orderTab, type OrderTab } from "./order-tabs";
import { OverviewTab } from "./overview-tab";
import { PhaseBadge, useNow, whenText } from "./parts";
import { RunsTab } from "./runs-tab";
import { SetCapButton } from "./set-cap";
import { TicketsTab } from "./tickets-tab";

/**
 * One Order (the mockup's Order screen): its header, its phase stepper, its
 * tabs (the selected one in `?tab=`, else the one its phase calls for), and
 * the rail saying what it waits on. Every word about the Order comes from the
 * Foreman's view helpers; everything updates live from the event stream.
 */
export function OrderDetail({ orderId }: { orderId: string }) {
  const { orders, status } = useForemanOrders();
  const order = orders.find((candidate) => candidate.id === orderId);
  if (!order) {
    return (
      <main className="redesigned max-w-none min-w-0 p-0">
        <div className="flex flex-col gap-3 px-4 py-6 md:px-gutter">
          {status === "Live" ? (
            <>
              <h1 className="m-0 text-xl font-semibold">There is no such Order.</h1>
              <Link href="/" className="text-link">
                Back to the Orders
              </Link>
            </>
          ) : (
            <>
              <h1 className="sr-only">Loading the Order…</h1>
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-7 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </>
          )}
        </div>
      </main>
    );
  }
  return <OrderPage order={order} />;
}

function OrderPage({ order }: { order: OrderView }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tab = orderTab(searchParams.get("tab"), order.phase);
  const selectTab = (next: string) => router.replace(`${pathname}?tab=${next}`, { scroll: false });
  const counts: Partial<Record<OrderTab, number>> = { tickets: order.tickets.length, runs: order.runs.length };

  return (
    <main className="redesigned flex max-w-none min-w-0 flex-col p-0">
      <Tabs value={tab} onValueChange={selectTab} className="gap-0">
        <header className="flex flex-col gap-3.5 border-b border-border-subtle px-4 pt-4 md:px-gutter">
          <OrderHeader order={order} />
          <PhaseStepper order={order} />
          <TabsList variant="line" aria-label="Order sections" className="-mb-px h-9 gap-1 overflow-x-auto p-0">
            {ORDER_TABS.map(({ id, label }) => (
              <TabsTrigger
                key={id}
                value={id}
                className="h-9 flex-none rounded-none border-0 border-b-2 border-transparent px-3 text-sm text-muted-foreground after:hidden data-[state=active]:border-primary data-[state=active]:text-foreground"
              >
                {label}
                {counts[id] !== undefined && counts[id] > 0 && <span className="font-normal text-muted-foreground"> {counts[id]}</span>}
              </TabsTrigger>
            ))}
          </TabsList>
        </header>
        <div className="flex flex-wrap items-start gap-6 px-4 pt-[22px] pb-10 md:px-gutter">
          <div className="min-w-0 flex-[999_1_520px]">
            <TabsContent value="overview">
              <OverviewTab order={order} />
            </TabsContent>
            <TabsContent value="tickets">
              <TicketsTab order={order} />
            </TabsContent>
            <TabsContent value="runs">
              <RunsTab order={order} />
            </TabsContent>
            <TabsContent value="cost">
              <CostTab order={order} />
            </TabsContent>
            <TabsContent value="evidence">
              <EvidenceTab order={order} />
            </TabsContent>
          </div>
          <OrderRail order={order} />
        </div>
      </Tabs>
    </main>
  );
}

function OrderHeader({ order }: { order: OrderView }) {
  const now = useNow(60_000);
  const origin = orderOrigin(order);
  return (
    <>
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
        <Link href="/" className="text-muted-foreground no-underline hover:text-foreground">
          Orders
        </Link>
        <span aria-hidden>/</span>
        <span aria-current="page" className="font-mono text-foreground">
          #{order.id.slice(0, 8)}
        </span>
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="m-0 text-[21px] leading-tight font-semibold tracking-[-0.01em]">{order.request}</h1>
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[12.5px] text-muted-foreground">
            <PhaseBadge phase={order.phase} />
            <span className="font-mono text-foreground">
              <TargetRepo order={order} />
            </span>
            <span data-testid="order-origin">
              Started {whenText(order.createdAt, now)}
              {origin && ` from ${origin === "Slack" ? "Slack" : `the ${origin}`}`}
            </span>
            <span title={`${tokenCount(order.cost.total)} tokens`}>
              <strong data-testid="order-cost" className="font-semibold text-foreground">
                {usd(order.cost.total.estimatedUsd)}
              </strong>{" "}
              of <span data-testid="order-cap">{usd(order.costCapUsd)}</span> cap · {tokenCount(order.cost.total)} tokens
            </span>
          </div>
        </div>
        <div className="flex gap-2">
          <OpenRepo order={order} />
          {isOpenOrder(order) && <SetCapButton order={order} />}
        </div>
      </div>
    </>
  );
}

const HEADER_ACTION =
  "flex h-8 items-center rounded-lg border border-input bg-transparent px-3 text-[12.5px] font-medium text-foreground no-underline hover:bg-accent";

/** Open on GitHub, or for a Local repo the folder's path to copy. */
function OpenRepo({ order }: { order: OrderView }) {
  if (!order.targetRepo.startsWith("local/")) {
    return (
      <a href={`https://github.com/${order.targetRepo}`} target="_blank" rel="noreferrer" className={HEADER_ACTION}>
        Open on GitHub
      </a>
    );
  }
  const folder = order.localPath ?? order.mergeGate?.pullRequest.delivered?.folder;
  if (folder === undefined) return null;
  return (
    <button type="button" className={HEADER_ACTION} title={folder} onClick={() => void copyPath(folder)}>
      Copy the folder&apos;s path
    </button>
  );
}

async function copyPath(folder: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(folder);
    showToast({ kind: "success", title: "Path copied", description: folder });
  } catch {
    showToast({ kind: "error", title: "Couldn't copy the path", description: folder });
  }
}

const STEP_STYLES = {
  done: "border-border text-muted-foreground",
  current: "border-working/35 bg-working/12 text-working",
  waiting: "border-border-subtle text-muted-foreground",
  skipped: "border-border-subtle text-muted-foreground line-through",
} as const;
const STEP_MARKS = { done: "✓", current: "●", waiting: "○", skipped: "–" } as const;
const STEP_WORDS = { done: "done", current: "now", waiting: "to come", skipped: "skipped" } as const;

/** Intake to Done (or Abandoned), each step done, current, waiting or skipped; the current one says what holds the Order. */
function PhaseStepper({ order }: { order: OrderView }) {
  const { orders, costs, settings } = useForemanOrders();
  const now = useNow(30_000);
  const newRuns = costs && settings && isOpenOrder(order) ? newRunsStatus({ settings, orders, costs, now }) : undefined;
  const steps = orderPhaseSteps(order, newRuns);
  return (
    <ol aria-label="Phases" className="m-0 mt-1 flex list-none flex-wrap items-center gap-1.5 p-0">
      {steps.map((step, index) => (
        <li key={step.label} aria-current={step.state === "current" ? "step" : undefined} className="flex items-center gap-1.5">
          <span
            className={cn(
              "flex h-[26px] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium",
              STEP_STYLES[step.state],
              step.state === "current" && step.label === "Abandoned" && "border-border bg-muted text-muted-foreground",
              step.state === "current" && step.note && "border-needs-you/40 bg-needs-you/12 text-needs-you",
            )}
          >
            <span aria-hidden>{STEP_MARKS[step.state]}</span>
            {step.label}
            <span className="sr-only"> ({STEP_WORDS[step.state]})</span>
            {step.note && (
              <span data-testid="phase-note" className="font-normal">
                {" "}
                · {step.note}
              </span>
            )}
          </span>
          {index < steps.length - 1 && <span aria-hidden className="h-px w-4 bg-input" />}
        </li>
      ))}
    </ol>
  );
}

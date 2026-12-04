import type { OrderPhase } from "@software-factory/foreman";

/** The Order page's tabs, as `?tab=` names them, with their labels. */
export const ORDER_TABS = [
  { id: "overview", label: "Overview" },
  { id: "tickets", label: "Tickets" },
  { id: "runs", label: "Runs" },
  { id: "cost", label: "Cost" },
  { id: "evidence", label: "Evidence" },
] as const;

export type OrderTab = (typeof ORDER_TABS)[number]["id"];

/**
 * The tab to show: the one `?tab=` names, else the one the phase calls for:
 * the spec and conversation until the Tickets are cut, the Tickets while
 * they're built, the evidence while Verifying, then the Overview again (the
 * merge Gate, the outcome).
 */
export function orderTab(param: string | null, phase: OrderPhase): OrderTab {
  const named = ORDER_TABS.find((tab) => tab.id === param);
  if (named) return named.id;
  switch (phase) {
    case "Ticketing":
    case "Building":
    case "Paused":
      return "tickets";
    case "Verifying":
      return "evidence";
    default:
      return "overview";
  }
}

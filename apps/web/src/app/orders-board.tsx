"use client";

import Link from "next/link";
import { usd } from "./cost-format";
import { CostTotals } from "./cost-totals";
import { TargetRepo } from "./target-repo";
import { useForemanOrders } from "@/hooks/use-foreman";

/** Renders the Orders the Foreman reports, newest first, each linking to its detail, with the Cost totals. */
export function OrdersBoard() {
  const { orders, costs } = useForemanOrders();

  return (
    <>
      <CostTotals report={costs} />
      <section aria-label="Orders">
        {orders.length === 0 ? (
          <p className="status">No Orders yet.</p>
        ) : (
          <ul className="board">
            {[...orders].reverse().map((order) => (
              <li key={order.id} className="order">
                <Link href={`/orders/${order.id}`}>{order.request}</Link>
                <span className="order-meta">
                  <span className="phase">{order.phase}</span>
                  {order.hold && <span className="hold-badge">On hold</span>}
                  <TargetRepo order={order} />
                  <span title={`Cap ${usd(order.costCapUsd)}`}>{usd(order.cost.total.estimatedUsd)}</span>
                  <time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleString()}</time>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

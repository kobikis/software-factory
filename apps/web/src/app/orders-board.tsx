"use client";

import Link from "next/link";
import { usd } from "./cost-format";
import { CostTotals } from "./cost-totals";
import { TargetRepo } from "./target-repo";
import { useForemanOrders } from "./use-foreman-orders";

/** Renders the Orders the Foreman reports, newest first, each linking to its detail, with the Cost totals. */
export function OrdersBoard() {
  const { orders, inbox, costs, status } = useForemanOrders();

  return (
    <>
      <CostTotals report={costs} />
      <section aria-labelledby="orders-heading">
        <header>
          <h2 id="orders-heading">Orders</h2>
          <Link href="/inbox" data-testid="inbox-link">
            Inbox ({inbox.length})
          </Link>
          <Link href="/assistant">Assistant</Link>
          <Link href="/brain">Brain</Link>
          <Link href="/settings">Settings</Link>
          <span className="status" data-testid="board-status">
            {status}
          </span>
        </header>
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

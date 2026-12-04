import type { OrderView } from "@software-factory/foreman";

/** An Order's Target Repo; when the owner typed a folder path, the path and what it resolved to ("~/code/app → owner/app"). */
export function TargetRepo({ order }: { order: Pick<OrderView, "targetRepo" | "localPath"> }) {
  return <span data-testid="target-repo">{order.localPath ? `${order.localPath} → ${order.targetRepo}` : order.targetRepo}</span>;
}

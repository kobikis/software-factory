import type { OrderView } from "@software-factory/foreman";

/**
 * An Order's Target Repos, each of a multi-repo Order; when the owner typed a
 * folder path, the path and what it resolved to ("~/code/app → owner/app").
 */
export function TargetRepo({ order }: { order: Pick<OrderView, "targetRepo" | "targetRepos" | "localPath"> }) {
  const first = order.localPath ? `${order.localPath} → ${order.targetRepo}` : order.targetRepo;
  return <span data-testid="target-repo">{[first, ...order.targetRepos.slice(1)].join(", ")}</span>;
}

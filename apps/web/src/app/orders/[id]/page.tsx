import { Suspense } from "react";
import { OrderDetail } from "./order-detail";

export default async function OrderPage({ params }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  return (
    // The page reads `?tab=` and `?run=`.
    <Suspense>
      <OrderDetail orderId={id} />
    </Suspense>
  );
}

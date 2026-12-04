import { OrderDetail } from "./order-detail";

export default async function OrderPage({ params }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  return (
    <main>
      <OrderDetail orderId={id} />
    </main>
  );
}

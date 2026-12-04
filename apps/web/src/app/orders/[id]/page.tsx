import Link from "next/link";
import { OrderDetail } from "./order-detail";

export default async function OrderPage({ params }: PageProps<"/orders/[id]">) {
  const { id } = await params;
  return (
    <main>
      <p>
        <Link href="/">← Orders</Link>
      </p>
      <OrderDetail orderId={id} />
    </main>
  );
}

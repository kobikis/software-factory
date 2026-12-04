import { OrdersBoard } from "./orders-board";
import { StartOrderForm } from "./start-order-form";

export default function OrdersBoardPage() {
  return (
    <main>
      <h1>Software Factory</h1>
      <StartOrderForm />
      <OrdersBoard />
    </main>
  );
}

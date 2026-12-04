import { Page } from "@/components/shell/page";
import { OrdersBoard } from "./orders-board";
import { StartOrderForm } from "./start-order-form";

export default function OrdersBoardPage() {
  return (
    <Page title="Orders">
      <StartOrderForm />
      <OrdersBoard />
    </Page>
  );
}

import Link from "next/link";
import { InboxList } from "./inbox-list";

export default function InboxPage() {
  return (
    <main>
      <p>
        <Link href="/">← Orders</Link>
      </p>
      <InboxList />
    </main>
  );
}

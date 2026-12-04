import Link from "next/link";
import { AssistantChat } from "./assistant-chat";

export default function AssistantPage() {
  return (
    <main>
      <p>
        <Link href="/">← Orders</Link>
      </p>
      <h1>Assistant</h1>
      <p className="status">
        Read-only research in its own trust zone: it can look things up, but can&apos;t run anything, reach your repos or
        send anything.
      </p>
      <AssistantChat />
    </main>
  );
}

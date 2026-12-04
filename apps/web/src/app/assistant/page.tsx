import Link from "next/link";
import { AssistantChat } from "./assistant-chat";
import { AssistantNotices } from "./assistant-notices";

export default function AssistantPage() {
  return (
    <main>
      <p>
        <Link href="/">← Orders</Link>
      </p>
      <h1>Assistant</h1>
      <p className="status">
        Read-only research in its own trust zone: it can look things up on the web and, read-only, in your Gmail, Calendar
        and Drive, but can&apos;t run anything, reach your repos or send anything.
      </p>
      <AssistantNotices />
      <AssistantChat />
    </main>
  );
}

import { ShieldCheck } from "lucide-react";
import { Page } from "@/components/shell/page";
import { AssistantChat } from "./assistant-chat";
import { AssistantNotices } from "./assistant-notices";

export default function AssistantPage() {
  return (
    <Page title="Assistant" summary="Read-only research, in its own trust zone" className="redesigned pb-0">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <AssistantChat />
        <div className="flex flex-col gap-5 lg:sticky lg:top-6">
          <AssistantNotices />
          <p className="m-0 flex gap-2.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
            <ShieldCheck aria-hidden className="mt-px size-4 shrink-0 text-done" />
            <span>
              It can look things up on the web and, read-only, in your Gmail, Calendar and Drive, but can&apos;t run anything, reach your
              repos or send anything. Whatever it proposes waits for you in the Inbox.
            </span>
          </p>
        </div>
      </div>
    </Page>
  );
}

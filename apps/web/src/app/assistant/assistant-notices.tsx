"use client";

import type { AssistantNotice } from "@software-factory/foreman";
import { Info, Newspaper, TriangleAlert } from "lucide-react";
import { useForemanOrders } from "@/hooks/use-foreman";
import { cn } from "@/lib/utils";
import { Eyebrow } from "@/components/eyebrow";
import { Markdown, webLink } from "@/components/markdown";

const KIND_LABELS: Record<AssistantNotice["kind"], string> = { Digest: "Digest", Urgent: "Urgent", Notice: "Notice", Watch: "Watch" };

/** The Assistant's weekday digests and urgent news, newest first. Slack's factory channel gets the same. */
export function AssistantNotices() {
  const { assistantNotices } = useForemanOrders();

  return (
    <section aria-labelledby="assistant-notices-heading" className="flex min-w-0 flex-col gap-2">
      <Eyebrow id="assistant-notices-heading">
        Digest and urgent news
      </Eyebrow>
      {assistantNotices.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">
          Nothing yet. The digest arrives at 08:00 on weekdays; otherwise the Assistant stays quiet unless something is urgent.
        </p>
      ) : (
        <ol aria-label="Assistant notices" className="m-0 flex list-none flex-col gap-2 p-0">
          {assistantNotices.toReversed().map((notice) => {
            const urgent = notice.kind === "Urgent";
            const Icon = urgent ? TriangleAlert : notice.kind === "Notice" ? Info : Newspaper;
            return (
              <li
                key={notice.id}
                className={cn(
                  "flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3",
                  urgent && "border-l-2 border-l-failed",
                )}
              >
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Icon aria-hidden className={cn("size-3.5", urgent ? "text-failed" : "text-primary")} />
                  <strong className={cn("font-semibold", urgent ? "text-failed" : "text-foreground")}>{KIND_LABELS[notice.kind]}</strong>
                  <time dateTime={notice.at}> · {new Date(notice.at).toLocaleString()}</time>
                </span>
                <Markdown source={notice.text} renderLink={webLink} compact className="text-sm leading-relaxed" />
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

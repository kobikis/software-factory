"use client";

import type { WatchChange, WatchView } from "@software-factory/foreman";
import { describeWatchSource, describeWatchThen, watchStatusText } from "@software-factory/foreman/client";
import { Eye } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Eyebrow } from "@/components/eyebrow";
import { Button } from "@/components/ui/button";
import { useForemanOrders } from "@/hooks/use-foreman";
import { inboxItemHref } from "@/lib/inbox-href";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";
import { taskChatHref } from "./assistant-tab";

/** The Watches heading's id: `watches` in the chat scrolls to it. */
export const WATCHES_HEADING = "assistant-watches-heading";

/**
 * The owner's watches (spec #262): each with where it looks, what it does,
 * when it last fired and its last error, to pause, resume or delete. A
 * watch is made in chat (`watch mail from:… then tell me`), here, in Slack or
 * on Telegram, and waits for approval in the Inbox. What it last fired on
 * is someone's subject or title: shown as plain text, never Markdown.
 */
export function AssistantWatches() {
  const { watches, inbox } = useForemanOrders();

  return (
    <section aria-labelledby={WATCHES_HEADING} className="flex min-w-0 scroll-mt-4 flex-col gap-2">
      <Eyebrow id={WATCHES_HEADING}>Watches</Eyebrow>
      {watches.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-border px-4 py-4 text-sm text-muted-foreground">
          No watches yet. Type <code className="font-mono text-xs">watch github review_requested owner/repo then tell me</code> in the chat, in
          Slack or on Telegram; it waits for your approval in the Inbox.
        </p>
      ) : (
        <ul aria-label="Watches" className="m-0 flex list-none flex-col gap-2 p-0">
          {watches.map((watch) => (
            <WatchRow key={watch.id} watch={watch} approvalId={inbox.find((item) => item.kind === "Watch" && item.watchId === watch.id)?.id} />
          ))}
        </ul>
      )}
    </section>
  );
}

function WatchRow({ watch, approvalId }: { watch: WatchView; approvalId: string | undefined }) {
  const [confirming, setConfirming] = useState(false);
  const name = `watch #${watch.number}`;
  const change = (verb: WatchChange) => sendCommand({ type: "ChangeWatch", watchId: watch.id, change: verb, from: "ui" });
  const failing = watch.pausedBecause !== undefined || (watch.failures ?? 0) > 0;

  return (
    <li
      aria-label={name}
      className={cn(
        "flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3 text-sm",
        watch.status === "Waiting" && "border-needs-you/40",
        failing && "border-l-2 border-l-failed",
      )}
    >
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Eye aria-hidden className="size-3.5 text-primary" />
        <strong className="font-semibold text-foreground">#{watch.number}</strong>
        <span data-testid="watch-status">· {watchStatusText(watch)}</span>
      </span>
      <p className="m-0 font-medium leading-relaxed">{watch.name}</p>
      <p className="m-0 text-xs text-muted-foreground">{describeWatchSource(watch.source)}</p>
      <p className="m-0 text-xs text-muted-foreground whitespace-pre-wrap">Then: {describeWatchThen(watch.then)}</p>
      {watch.lastFired !== undefined && (
        <p className="m-0 text-xs text-muted-foreground" data-testid="watch-last-fired">
          Last fired <time dateTime={watch.lastFired.at}>{new Date(watch.lastFired.at).toLocaleString()}</time>: {watch.lastFired.title}
          {watch.lastFired.taskId !== undefined && (
            <>
              {" "}
              <Link href={taskChatHref(watch.lastFired.taskId)} className="text-link underline underline-offset-2">
                See the Task
              </Link>
            </>
          )}
        </p>
      )}
      {watch.lastError !== undefined && (
        <p className={cn("m-0 text-xs", failing ? "text-failed" : "text-muted-foreground")} data-testid="watch-last-error">
          Last error <time dateTime={watch.lastError.at}>{new Date(watch.lastError.at).toLocaleString()}</time>: {watch.lastError.reason}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {watch.status === "Waiting" && (
          <Link href={approvalId ? inboxItemHref(approvalId) : "/inbox"} className="text-xs text-link underline underline-offset-2">
            Approve in the Inbox
          </Link>
        )}
        {watch.status === "Active" && (
          <Button size="xs" variant="outline" aria-label={`Pause ${name}`} onClick={() => void change("pause")}>
            Pause
          </Button>
        )}
        {watch.status === "Paused" && (
          <Button size="xs" variant="outline" aria-label={`Resume ${name}`} onClick={() => void change("resume")}>
            Resume
          </Button>
        )}
        {confirming ? (
          <span role="group" aria-label={`Delete ${name}?`} className="flex items-center gap-2 text-xs">
            Delete it?
            <Button size="xs" variant="destructive" onClick={() => void change("delete")}>
              Delete
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </span>
        ) : (
          <Button size="xs" variant="ghost" aria-label={`Delete ${name}…`} onClick={() => setConfirming(true)}>
            Delete…
          </Button>
        )}
      </div>
    </li>
  );
}

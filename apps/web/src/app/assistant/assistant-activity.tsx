"use client";

import type { AssistantAccessEntry, AssistantLookupTool } from "@software-factory/foreman";
import { ASSISTANT_LOOKUP_LABELS, ASSISTANT_LOOKUP_TOOLS, assistantActivityGroups, assistantActivityLine } from "@software-factory/foreman/client";
import { CircleAlert, RefreshCw } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Eyebrow } from "@/components/eyebrow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useForemanOrders } from "@/hooks/use-foreman";
import { sendCommand } from "../send-command";

type Loaded = { readonly entries: readonly AssistantAccessEntry[] } | { readonly error: string };

async function readActivity(): Promise<Loaded> {
  try {
    const response = await fetch("/api/assistant/activity", { cache: "no-store" });
    const body = (await response.json()) as { ok: boolean; entries?: AssistantAccessEntry[]; error?: string };
    return body.ok && body.entries ? { entries: body.entries } : { error: body.error ?? "The factory couldn't ask the Assistant." };
  } catch {
    return { error: "Couldn't reach the factory." };
  }
}

/**
 * What the Assistant read (README "What the Assistant read"): every lookup it
 * made in the last 30 days, grouped by the Task (or heartbeat, or digest) it
 * was for, newest first, with a filter by tool, and one by Task (`?task=`,
 * where each Task in the chat links). Each entry is the lookup's
 * shape, never what it read; Slack's `assistant activity` lists the latest
 * ten in the same words. The log lives with the Assistant: this asks for it
 * again whenever a Task ends, a notice arrives or the log is cleared.
 */
export function AssistantActivity({ taskId }: { readonly taskId?: string | undefined }) {
  const { assistantTasks, assistantNotices, assistantActivityClearedAt } = useForemanOrders();
  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  const [tool, setTool] = useState<AssistantLookupTool | "">("");
  const router = useRouter();
  const pathname = usePathname();
  const reload = useCallback(() => {
    void readActivity().then(setLoaded);
  }, []);

  // A Task that ends or a heartbeat that reports may have looked things up.
  const ended = assistantTasks.filter((task) => task.status !== "Working").length;
  useEffect(reload, [reload, ended, assistantNotices.length, assistantActivityClearedAt]);

  const entries = loaded && "entries" in loaded ? loaded.entries : [];
  const groups = assistantActivityGroups(entries, assistantTasks, { tool: tool === "" ? undefined : tool, taskId });
  const taskTitle = taskId === undefined ? undefined : `Task: ${assistantTasks.find((task) => task.id === taskId)?.text ?? taskId}`;

  return (
    <section aria-labelledby="assistant-activity-heading" className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Eyebrow id="assistant-activity-heading">What the Assistant read</Eyebrow>
          <p className="m-0 text-sm text-muted-foreground">
            Each lookup it made in the last 30 days: the query or address it used and how many results came back. Never what it read.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Label className="flex-row items-center gap-2 font-normal">
            Tool
            <select
              value={tool}
              onChange={(event) => setTool(event.target.value as AssistantLookupTool | "")}
              className="h-8 rounded-lg border border-input bg-background px-2 text-sm text-foreground"
            >
              <option value="">All tools</option>
              {ASSISTANT_LOOKUP_TOOLS.map((name) => (
                <option key={name} value={name}>
                  {ASSISTANT_LOOKUP_LABELS[name]}
                </option>
              ))}
            </select>
          </Label>
          <Button variant="outline" size="sm" className="h-8" onClick={reload}>
            <RefreshCw aria-hidden className="size-3.5" />
            Refresh
          </Button>
          <ClearLog count={entries.length} onCleared={reload} />
        </div>
      </header>
      {taskTitle !== undefined && (
        <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 break-words">Showing only the lookups for {taskTitle}</span>
          <Button variant="outline" size="sm" className="h-7" onClick={() => router.replace(`${pathname}?tab=activity`, { scroll: false })}>
            Show all lookups
          </Button>
        </p>
      )}
      {loaded === undefined ? (
        <p className="m-0 text-sm text-muted-foreground" role="status">
          Asking the Assistant…
        </p>
      ) : "error" in loaded ? (
        <p role="alert" className="m-0 flex items-center gap-1.5 text-sm text-failed">
          <CircleAlert aria-hidden className="size-4 shrink-0" />
          Couldn&apos;t read what the Assistant read: {loaded.error}
        </p>
      ) : groups.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
          {entries.length === 0
            ? "The Assistant hasn't looked anything up in the last 30 days."
            : taskId !== undefined && tool === ""
              ? "This Task looked nothing up (or its lookups were cleared)."
              : "No lookups with that tool."}
        </p>
      ) : (
        <ol aria-label="Lookups by Task" className="m-0 flex list-none flex-col gap-3 p-0">
          {groups.map((group) => (
            <li key={group.key}>
              <section aria-label={group.title} className="flex flex-col gap-2 rounded-xl border border-border-subtle bg-card px-4 py-3">
                <h3 className="m-0 text-sm font-semibold break-words">{group.title}</h3>
                <ol aria-label={`Lookups for ${group.title}`} className="m-0 flex list-none flex-col gap-1 p-0">
                  {group.entries.map((entry, index) => (
                    <li key={`${entry.at}-${index}`} className="flex flex-wrap items-baseline gap-x-3 text-sm">
                      <time dateTime={entry.at} className="font-mono text-xs text-muted-foreground">
                        {new Date(entry.at).toLocaleString()}
                      </time>
                      <span className="min-w-0 break-all">{assistantActivityLine(entry)}</span>
                    </li>
                  ))}
                </ol>
              </section>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Clear log: deletes the whole log after a confirmation. The factory records that it was cleared, and nothing it held. */
function ClearLog({ count, onCleared }: { count: number; onCleared: () => void }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);

  async function clear() {
    setSending(true);
    const result = await sendCommand({ type: "ClearAssistantActivity", from: "ui" });
    setSending(false);
    if (result.ok) {
      setOpen(false);
      onCleared();
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-8" disabled={count === 0}>
          Clear log…
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Clear what the Assistant read?</DialogTitle>
        <DialogDescription>
          This deletes all {count} {count === 1 ? "entry" : "entries"} from the Assistant&apos;s access log, for good. The factory records that you cleared
          it, and nothing the entries held.
        </DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Keep it
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" disabled={sending} onClick={clear}>
            Clear log
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

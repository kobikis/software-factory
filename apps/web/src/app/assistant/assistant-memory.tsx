"use client";

import type { AssistantMemoryEntry, AssistantMemoryPage, AssistantTaskView, CommandResult, ForemanCommand } from "@software-factory/foreman";
import {
  ASSISTANT_MEMORY_PAGE_LIMIT,
  ASSISTANT_MEMORY_PAGE_SIZE,
  MEMORY_EXTERNAL_LABEL,
  memoryEntrySource,
  memoryEntryTitle,
  memoryPageSummary,
} from "@software-factory/foreman/client";
import { Brain, Globe, Newspaper } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Eyebrow } from "@/components/eyebrow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useForemanOrders } from "@/hooks/use-foreman";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";

/** What the owner types to confirm Forget everything. */
const FORGET_EVERYTHING_WORD = "forget";

/** How long typing in the search box waits before it searches. */
const SEARCH_DELAY_MS = 250;

type Loaded = { readonly page: AssistantMemoryPage; readonly search: string } | { readonly error: string } | undefined;

/** Reads the page the owner is viewing from the Assistant, through the factory, which keeps none of it. */
async function readMemory(search: string, limit: number): Promise<AssistantMemoryPage> {
  const response = await fetch("/api/assistant/memory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ search, limit }),
    cache: "no-store",
  });
  const body = (await response.json()) as AssistantMemoryPage | { error: string };
  if ("error" in body) throw new Error(body.error);
  return body;
}

/**
 * The Memory tab: what the Assistant remembers (past Tasks it can recall, and
 * its digests), newest first, with search; Forget one, Forget everything, and
 * the switch that pauses new memories. Each page is read from the Assistant
 * when shown and lives only in this page.
 */
export function AssistantMemory() {
  const { assistantTasks } = useForemanOrders();
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(ASSISTANT_MEMORY_PAGE_SIZE);
  const [loaded, setLoaded] = useState<Loaded>(undefined);
  const [reloads, setReloads] = useState(0);
  const reload = useCallback(() => setReloads((count) => count + 1), []);
  // A Task that ends may have made a memory.
  const ended = assistantTasks.filter((task) => task.status !== "Working").length;

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    let current = true;
    readMemory(search, limit).then(
      (page) => current && setLoaded({ page, search }),
      (error: unknown) => current && setLoaded({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      current = false;
    };
  }, [search, limit, reloads, ended]);

  /** Sends a memory command and reads the page again. */
  const change = useCallback(
    async (command: ForemanCommand): Promise<CommandResult> => {
      const result = await sendCommand(command);
      reload();
      return result;
    },
    [reload],
  );

  const page = loaded && "page" in loaded ? loaded.page : undefined;

  return (
    <section aria-labelledby="assistant-memory-heading" className="flex max-w-3xl min-w-0 flex-col gap-4 pb-10">
      <div className="flex flex-col gap-1">
        <Eyebrow id="assistant-memory-heading">What the Assistant remembers</Eyebrow>
        <p className="m-0 text-sm text-muted-foreground">
          It recalls these in later Tasks. A Task that read mail, the calendar, Drive or the web could have been steered by what it read, so its
          memory is marked {MEMORY_EXTERNAL_LABEL}. Forget anything that looks wrong.
        </p>
      </div>
      <PauseSwitch paused={page?.paused} onChange={(paused) => change({ type: "PauseAssistantMemory", paused, from: "ui" })} />
      <form role="search" aria-label="Search memory" className="flex items-end gap-2" onSubmit={(event: FormEvent) => (event.preventDefault(), setSearch(typed.trim()))}>
        <Label className="flex-1">
          Search memory
          <Input type="search" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Words in a request or an answer" />
        </Label>
        <ForgetEverything disabled={page !== undefined && page.total === 0 && search === ""} onConfirm={() => change({ type: "ForgetAllAssistantMemory", from: "ui" })} />
      </form>
      {loaded === undefined ? (
        <p role="status" className="m-0 text-sm text-muted-foreground">
          Reading the Assistant&apos;s memory…
        </p>
      ) : "error" in loaded ? (
        <p role="alert" className="m-0 rounded-xl border border-failed/40 px-4 py-3 text-sm text-failed">
          Couldn&apos;t read the Assistant&apos;s memory: {loaded.error}
        </p>
      ) : (
        <>
          <p role="status" aria-label="Memory summary" className="m-0 text-sm text-muted-foreground">
            {memoryPageSummary(loaded.page, loaded.search)}
          </p>
          {loaded.page.entries.length > 0 && (
            <ul aria-label="Memories" className="m-0 flex list-none flex-col gap-2 p-0">
              {loaded.page.entries.map((entry) => (
                <MemoryRow key={entry.id} entry={entry} tasks={assistantTasks} onForget={() => change({ type: "ForgetAssistantMemory", entryId: entry.id, from: "ui" })} />
              ))}
            </ul>
          )}
          {loaded.page.entries.length < loaded.page.total && limit < ASSISTANT_MEMORY_PAGE_LIMIT && (
            <Button variant="outline" size="sm" className="self-start" onClick={() => setLimit((shown) => Math.min(shown + ASSISTANT_MEMORY_PAGE_SIZE, ASSISTANT_MEMORY_PAGE_LIMIT))}>
              Show more
            </Button>
          )}
        </>
      )}
    </section>
  );
}

/** The switch that stops new memories, for instance while testing. */
function PauseSwitch({ paused, onChange }: { paused: boolean | undefined; onChange: (paused: boolean) => Promise<unknown> }) {
  const [sending, setSending] = useState(false);
  const on = paused === true;
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-border-subtle bg-card px-3.5 py-3">
      <div className="flex flex-col gap-0.5">
        <span id="memory-pause-label" className="text-sm font-medium">
          Pause memory
        </span>
        <span id="memory-pause-description" className="text-xs text-muted-foreground">
          {on ? "Paused: the Assistant answers, but remembers nothing new." : "The Assistant remembers each Task and digest."}
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby="memory-pause-label"
        aria-describedby="memory-pause-description"
        disabled={paused === undefined || sending}
        onClick={async () => {
          setSending(true);
          await onChange(!on);
          setSending(false);
        }}
        className={cn(
          "relative inline-flex h-5 w-9 flex-none items-center rounded-full border border-border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          on ? "bg-primary" : "bg-muted",
        )}
      >
        <span aria-hidden className={cn("block size-4 rounded-full bg-background shadow-sm transition-transform", on ? "translate-x-4" : "translate-x-0.5")} />
      </button>
    </div>
  );
}

function MemoryRow({ entry, tasks, onForget }: { entry: AssistantMemoryEntry; tasks: readonly AssistantTaskView[]; onForget: () => Promise<unknown> }) {
  const [confirming, setConfirming] = useState(false);
  const title = memoryEntryTitle(entry);
  const Icon = entry.kind === "digest" ? Newspaper : Brain;
  return (
    <li aria-label={title} className={cn("flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3 text-sm", entry.external && "border-l-2 border-l-needs-you")}>
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Icon aria-hidden className="size-3.5 text-primary" />
        <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
        <span>· {memoryEntrySource(entry, tasks)}</span>
        {entry.external && (
          <span className="inline-flex items-center gap-1 font-medium text-needs-you">
            · <Globe aria-hidden className="size-3" />
            {MEMORY_EXTERNAL_LABEL}
          </span>
        )}
      </span>
      <p className="m-0 font-medium">{title}</p>
      <p className={cn("m-0 line-clamp-4 leading-relaxed whitespace-pre-wrap", entry.failed && "text-failed")}>
        {entry.failed ? `Failed: ${entry.content}` : entry.content}
      </p>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {confirming ? (
          <span role="group" aria-label={`Forget “${title}”?`} className="flex items-center gap-2 text-xs">
            Forget it? The Assistant won&apos;t recall it again.
            <Button size="xs" variant="destructive" onClick={() => void onForget()}>
              Forget
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </span>
        ) : (
          <Button size="xs" variant="ghost" aria-label={`Forget “${title}”…`} onClick={() => setConfirming(true)}>
            Forget…
          </Button>
        )}
      </div>
    </li>
  );
}

/** Forget everything: a dialog that asks the owner to type a word first. */
function ForgetEverything({ disabled, onConfirm }: { disabled: boolean; onConfirm: () => Promise<CommandResult> }) {
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const confirmed = word.trim().toLowerCase() === FORGET_EVERYTHING_WORD;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || sending) return;
    setSending(true);
    const result = await onConfirm();
    setSending(false);
    if (result.ok) setOpen(false);
    else setError(result.error);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setWord("");
        setError(null);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} className="text-failed">
          Forget everything…
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} aria-label="Forget everything" className="flex flex-col gap-4">
          <DialogTitle>Forget everything?</DialogTitle>
          <DialogDescription>
            The Assistant forgets every Task and digest it remembers, and can&apos;t recall them again. This can&apos;t be undone. Type{" "}
            <strong>{FORGET_EVERYTHING_WORD}</strong> to confirm.
          </DialogDescription>
          <Label>
            Type {FORGET_EVERYTHING_WORD} to confirm
            <Input autoComplete="off" value={word} onChange={(event) => setWord(event.target.value)} />
          </Label>
          {error && (
            <p role="alert" className="m-0 text-sm text-failed">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="destructive" disabled={!confirmed || sending}>
              Forget everything
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

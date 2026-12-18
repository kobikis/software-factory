"use client";

import { attachmentRefusal, CHAT_ATTACHMENTS_MAX_COUNT, chatAttachmentsRefusal, NOTE_ATTACHMENT_MAX_BYTES } from "@software-factory/assistant/protocol";
import type { AssistantApprovalView, AssistantTaskView, ChatAttachment, ListReply, RememberProposalView, TodoView } from "@software-factory/foreman";
import {
  ASSISTANT_QUEUED,
  conversationSummaries,
  isGitHubLink,
  LIST_DELETE_BUTTONS,
  listDeleted,
  listKept,
  mcpSkippedText,
  ORIGIN_NAMES,
  parseFactCommand,
  parseListCommand,
  rememberButtons,
  rememberProposalLine,
  scheduleWords,
  todoWords,
  watchChatCommand,
} from "@software-factory/foreman/client";
import { CircleAlert, Clock, FileIcon, LoaderCircle, MessageSquarePlus, Paperclip, Sparkles, User, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Eyebrow } from "@/components/eyebrow";
import { Markdown, webLink } from "@/components/markdown";
import { SendKeysHint } from "@/components/send-keys-hint";
import { SkillsUsed } from "@/components/skills-used";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useForemanOrders } from "@/hooks/use-foreman";
import { submitOnEnter } from "@/lib/field-submit";
import { cn } from "@/lib/utils";
import { tokenBreakdown, tokens, usd } from "../cost-format";
import { sendCommand } from "../send-command";
import { askAssistant } from "./assistant-request";
import { taskActivityHref, taskAnchor } from "./assistant-tab";
import { chatHref, chatTasks, conversationTitle } from "./assistant-conversations";
import { AssistantTaskProgress } from "./assistant-task-progress";
import { SaveAsSkill, SkillOffer } from "./assistant-skill-offer";
import { WATCHES_HEADING } from "./assistant-watches";

/**
 * The Assistant chat, and the box to ask, pinned to the bottom. ↵ asks; ⇧↵ or
 * Ctrl+↵ starts a new line, as in Slack. With a conversation open (`?chat=`),
 * it shows that conversation and the box continues it; New chat closes it,
 * and then the chat shows every Task, from every Surface, oldest first, and
 * the box starts a new conversation. Past conversations are listed to reopen.
 */
export function AssistantChat({ initialChat }: { initialChat?: string | undefined }) {
  const { assistantTasks: everyTask, schedules, todos, status } = useForemanOrders();
  const [open, setOpen] = useState<string | undefined>(initialChat);
  const assistantTasks = chatTasks(everyTask, open);
  /** Opens a conversation, or none (New chat); the address says which, so a reload keeps it. */
  function openChat(next: string | undefined) {
    setOpen(next);
    setError(null);
    window.history.replaceState(null, "", chatHref(next));
  }
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The reply to a fact command (`remember …`, `facts`, `forget fact 3`), which starts no Task.
  const [factReply, setFactReply] = useState<string | null>(null);
  // The reply to a list command (`list groceries: milk`, `lists`, spec #273), which starts no Task; `list delete …` waits for Delete or Keep.
  const [listReply, setListReply] = useState<ListReply | null>(null);
  const [sending, setSending] = useState(false);
  // The to-do `todo …` just added, by id: the chat says so, with its number once it arrives.
  const [addedTodo, setAddedTodo] = useState<string | undefined>(undefined);
  // Attachments for the next message, already read and checked, each with its size: each goes with the Task and only its name is kept.
  const [files, setFiles] = useState<readonly Picked[]>([]);
  // What a screen reader hears when files join the next message (a refusal is the alert's).
  const [announcement, setAnnouncement] = useState("");
  // Picked files are read and encoded before they can go: Ask and the paperclip wait for that.
  const [reading, setReading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const paperclip = useRef<HTMLButtonElement>(null);
  const end = useRef<HTMLDivElement>(null);

  // The chat always shows its latest message, as a chat does: on opening, and
  // whenever a Task arrives or one's answer, failure or approvals change. It
  // scrolls to a mark after the box, since the box is sticky and so always
  // counts as in view.
  const latest = chatSignature(assistantTasks);
  useEffect(() => {
    if (latest !== "") end.current?.scrollIntoView({ block: "end" });
  }, [latest]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    setAddedTodo(undefined);
    setFactReply(null);
    setListReply(null);
    // `list …` and `lists` read and change the owner's lists, as in Slack and Telegram: no Task, no model.
    if (files.length === 0 && parseListCommand(text) !== undefined) {
      const reply = await askAssistant<{ reply: string; confirmDelete?: ListReply["confirmDelete"] }>("/api/assistant/lists/chat", { text });
      if (reply.ok) {
        setListReply({ text: reply.reply, ...(reply.confirmDelete && { confirmDelete: reply.confirmDelete }) });
        setText("");
      } else setError(reply.error);
      setSending(false);
      return;
    }
    // `remember …`, `facts` and `forget fact 3` change the owner's facts, as in Slack and Telegram: no Task, no model.
    if (files.length === 0 && parseFactCommand(text) !== undefined) {
      const reply = await askAssistant<{ reply: string }>("/api/assistant/facts/chat", { text });
      if (reply.ok) {
        setFactReply(reply.reply);
        setText("");
      } else setError(reply.error);
      setSending(false);
      return;
    }
    // `todo …` adds a to-do in the owner's words (spec #263); the Assistant never sees it.
    const todo = files.length === 0 ? todoWords(text) : undefined;
    if (todo !== undefined) {
      const added = await sendCommand({ type: "AddTodo", text: todo.text, ...(todo.due !== undefined && { due: todo.due }), from: "ui" });
      if (added.ok && "todoId" in added) {
        setText("");
        setAddedTodo(added.todoId);
      } else if (!added.ok) setError(added.error);
      setSending(false);
      return;
    }
    // `watch …`, `watches` and `watch pause 2` (spec #262): the owner's watches, read by the factory with no model; the Assistant never sees them.
    const watch = files.length === 0 ? watchChatCommand(text) : undefined;
    if (watch !== undefined) {
      if (watch.kind === "list") {
        setText("");
        document.getElementById(WATCHES_HEADING)?.scrollIntoView({ block: "start" });
      } else {
        const done = await sendCommand(
          watch.kind === "create" ? { type: "WatchFromChat", words: watch.words, from: "ui" } : { type: "ChangeWatch", watchId: watch.watchId, change: watch.change, from: "ui" },
        );
        if (done.ok) setText("");
        else setError(done.error);
      }
      setSending(false);
      return;
    }
    // `schedule every monday 8:00 …` is the owner asking for a schedule, which waits for their approval in the Inbox; the Assistant never sees it.
    const words = scheduleWords(text);
    const result = await sendCommand(
      words === undefined
        ? {
            type: "StartAssistantTask",
            text,
            from: "ui",
            ...(files.length > 0 && { attachments: files.map(({ attachment }) => attachment) }),
            // The open conversation continues; with none open, this message starts one.
            conversation: open === undefined ? "new" : { id: open },
          }
        : { type: "ScheduleFromChat", words, from: "ui" },
    );
    if (result.ok) {
      setText("");
      // A new conversation is known by its first Task: it is the one open now.
      if (words === undefined && open === undefined && "taskId" in result) openChat(result.taskId);
      if (words === undefined) {
        setFiles([]);
        setAnnouncement("");
      }
    } else setError(result.error);
    setSending(false);
  }

  /** Takes the picked files, each checked (name, 25 MB, type) and all together (10 files, 25 MB a message); the server and the Assistant check again. */
  async function pick(list: FileList | null) {
    const sizes = files.map(({ size }) => size);
    const refusals = new Set<string>();
    const accepted: File[] = [];
    for (const file of list ?? []) {
      const refusal = attachmentRefusal(file.name, file.type, file.size) ?? chatAttachmentsRefusal([...sizes, file.size]);
      if (refusal !== undefined) refusals.add(refusal);
      else {
        accepted.push(file);
        sizes.push(file.size);
      }
    }
    setReading(true);
    const read = await Promise.allSettled(accepted.map(async (file) => ({ attachment: await readChatAttachment(file), size: file.size })));
    setReading(false);
    const taken = read.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : []));
    // A file the browser couldn't read is named, never dropped without a word.
    accepted.forEach((file, index) => read[index]?.status === "rejected" && refusals.add(`Couldn't read ${file.name}: pick it again.`));
    setError(refusals.size > 0 ? [...refusals].join(" ") : null);
    setFiles((current) => [...current, ...taken]);
    if (taken.length > 0) setAnnouncement(`Attached ${taken.map(({ attachment }) => attachment.name).join(", ")}.`);
  }
  /** Takes a file off the next message; focus goes back to the paperclip, since the file's own button is gone. */
  function remove(index: number) {
    const name = files[index]?.attachment.name;
    setFiles((current) => current.filter((_, at) => at !== index));
    if (name !== undefined) setAnnouncement(`Removed ${name}.`);
    paperclip.current?.focus();
  }
  return (
    <section aria-labelledby="assistant-tasks-heading" className="flex min-h-[calc(100dvh-160px)] min-w-0 flex-col">
      <header className="flex items-center justify-between gap-3 pb-2">
        <Eyebrow id="assistant-tasks-heading">{open === undefined ? "Tasks" : "Conversation"}</Eyebrow>
        <span className="flex items-center gap-3">
          {open !== undefined && (
            <Button type="button" variant="outline" size="sm" onClick={() => openChat(undefined)}>
              <MessageSquarePlus aria-hidden />
              New chat
            </Button>
          )}
          <span className="text-xs text-muted-foreground" data-testid="assistant-status">
            {status}
          </span>
        </span>
      </header>
      <PastConversations tasks={everyTask} open={open} onOpen={openChat} />
      <div className="flex-1">
        {assistantTasks.length === 0 ? (
          <p className="m-0 rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            {open === undefined ? "No Assistant Tasks yet. Ask it something below, or mention it in Slack." : "Nothing in this conversation yet."}
          </p>
        ) : (
          <ol aria-label="Assistant Tasks" className="m-0 flex list-none flex-col rounded-xl border border-border-subtle bg-card p-0">
            {assistantTasks.map((task) => (
              <AssistantTask
                key={task.id}
                task={task}
                scheduleNumber={schedules.find((schedule) => schedule.id === task.scheduleId)?.number}
                // A drafting Task is a conversation of its own: with one open, the chat follows it there.
                onDrafting={open === undefined ? undefined : openChat}
              />
            ))}
          </ol>
        )}
      </div>
      <form
        onSubmit={submit}
        aria-label="New Assistant Task"
        className="sticky bottom-0 z-10 mt-4 flex flex-col gap-2 border-t border-border-subtle bg-background pt-3 pb-4"
      >
        <label htmlFor="assistant-ask" className="sr-only">
          Ask the Assistant
        </label>
        <Textarea
          id="assistant-ask"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={submitOnEnter}
          rows={3}
          placeholder={
            open === undefined
              ? "Start a new conversation: ask the Assistant to look something up, or: schedule every monday 8:00 summarise my mail"
              : "Continue this conversation: the Assistant sees its earlier turns"
          }
          aria-describedby="assistant-ask-hint"
          className="resize-y"
        />
        <input ref={picker} type="file" multiple accept="image/*,audio/*,video/*" hidden onChange={(event) => void pick(event.target.files).finally(() => (event.target.value = ""))} />
        {files.length > 0 && (
          <ul aria-label="Files for the next message" className="m-0 flex list-none flex-wrap gap-2 p-0">
            {files.map(({ attachment: file }, index) => (
              <li key={`${index}:${file.name}`} className="flex items-center gap-1 rounded-md border border-border-subtle bg-card py-0.5 pr-0.5 pl-2 text-sm">
                <FileIcon aria-hidden className="size-3.5 shrink-0" />
                {file.name}
                <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${file.name}`} onClick={() => remove(index)}>
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p role="status" className="sr-only">
          {announcement}
        </p>
        {factReply && (
          <p role="status" aria-label="Facts reply" className="m-0 rounded-lg border border-border-subtle bg-card px-3 py-2 text-sm whitespace-pre-wrap">
            {factReply}
          </p>
        )}
        {listReply && <ListCommandReply reply={listReply} onDecided={setListReply} />}
        {addedTodo !== undefined && <AddedTodo todo={todos.find((candidate) => candidate.id === addedTodo)} />}
        {error && (
          <p role="alert" className="m-0 flex items-center gap-1.5 text-sm text-failed">
            <CircleAlert aria-hidden className="size-4 shrink-0" />
            {error}
          </p>
        )}
        <div className="flex items-center gap-3">
          {/* Files picked while a message is sending would be cleared with it: the paperclip waits. */}
          <Button
            ref={paperclip}
            type="button"
            variant="outline"
            size="icon"
            aria-label="Attach files"
            aria-busy={reading}
            title={`Attach images, audio or video (up to ${CHAT_ATTACHMENTS_MAX_COUNT} files, ${NOTE_ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB together)`}
            disabled={sending || reading}
            onClick={() => picker.current?.click()}
          >
            {reading ? <LoaderCircle aria-hidden className="animate-spin" /> : <Paperclip aria-hidden />}
          </Button>
          <Button type="submit" disabled={sending || reading}>
            Ask
          </Button>
          <SendKeysHint id="assistant-ask-hint" />
        </div>
      </form>
      <div ref={end} aria-hidden />
    </section>
  );
}

/** A list command's reply; under `list delete …`, Delete and Keep, and what came of the choice. */
function ListCommandReply({ reply, onDecided }: { reply: ListReply; onDecided: (reply: ListReply) => void }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = reply.confirmDelete;
  async function decide(remove: boolean) {
    if (confirm === undefined) return;
    if (!remove) return onDecided({ text: listKept(confirm.title) });
    setDeleting(true);
    const done = await askAssistant(`/api/assistant/lists/${encodeURIComponent(confirm.listId)}`, undefined, "DELETE");
    setDeleting(false);
    if (done.ok) onDecided({ text: listDeleted(confirm.title) });
    else setError(done.error);
  }
  return (
    <div role="status" aria-label="Lists reply" className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-card px-3 py-2 text-sm">
      <p className="m-0 whitespace-pre-wrap">{reply.text}</p>
      {confirm && (
        <div className="flex gap-2">
          <Button size="sm" variant="destructive" disabled={deleting} onClick={() => void decide(true)}>{LIST_DELETE_BUTTONS.yes}</Button>
          <Button size="sm" variant="ghost" disabled={deleting} onClick={() => void decide(false)}>{LIST_DELETE_BUTTONS.no}</Button>
        </div>
      )}
      {error && <p role="alert" className="m-0 text-failed">{error}</p>}
    </div>
  );
}

/** What `todo …` in the chat did: the to-do it added, once it arrives, and where the list is. */
function AddedTodo({ todo }: { todo: TodoView | undefined }) {
  return (
    <p role="status" className="m-0 text-sm text-muted-foreground">
      {todo === undefined ? "Added the to-do." : `Added to-do #${todo.number}: ${todo.text}${todo.due === undefined ? "" : ` (due ${todo.due})`}`}{" "}
      <Link href="/assistant?tab=todos" className="text-link underline underline-offset-2">
        To-dos
      </Link>
    </p>
  );
}

/** A file picked for the next message: as the Task takes it, and its size in bytes. */
type Picked = { readonly attachment: ChatAttachment; readonly size: number };
/** A picked file as the Task takes it: its name, its type and its bytes as base64. */
async function readChatAttachment(file: File): Promise<ChatAttachment> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return { name: file.name, mimeType: file.type, data: btoa(binary) };
}
/** What the chat shows, in short: it changes whenever a message is added or grows. */
function chatSignature(tasks: readonly AssistantTaskView[]): string {
  return tasks
    .map((task) =>
      [task.id, task.status, task.result?.length ?? "", task.failure?.length ?? "", task.stepCount ?? "", task.checklist?.length ?? "", ...(task.approvals ?? []).map((approval) => `${approval.status}${approval.detail?.length ?? ""}`), ...(task.rememberProposals ?? []).map((proposal) => proposal.status), task.skillOffer?.status ?? "", task.factoryLines?.length ?? ""].join(":"),
    )
    .join("|");
}

/** One Task: the owner's words as typed, then the Assistant's answer or failure as Markdown, and what it proposed. */
export function AssistantTask({
  task,
  scheduleNumber,
  onDrafting,
}: {
  task: AssistantTaskView;
  scheduleNumber: number | undefined;
  /** A Task started to draft a Skill from this one, by its id. */
  onDrafting?: ((taskId: string) => void) | undefined;
}) {
  return (
    <li id={taskAnchor(task.id)} className="flex scroll-mt-4 flex-col gap-4 border-b border-border-subtle px-[18px] py-4 last:border-0">
      <Message
        avatar={<User aria-hidden className="size-3.5" />}
        avatarClass="bg-primary text-primary-foreground"
        meta={
          <>
            <strong className="font-semibold text-foreground">Owner</strong> · via {ORIGIN_NAMES[task.from]}
            {task.scheduleId !== undefined && <> · scheduled{scheduleNumber !== undefined && ` (#${scheduleNumber})`}</>}
            {task.watchId !== undefined && <> · from a watch</>}
            {task.late && <> · late: missed while the factory was off</>}
            <time dateTime={task.startedAt}> · {new Date(task.startedAt).toLocaleString()}</time>
          </>
        }
      >
        {task.text !== "" && <p className="m-0 text-sm whitespace-pre-wrap">{task.text}</p>}
        {task.attachments && task.attachments.length > 0 && (
          <ul aria-label="Attached files" className="m-0 flex list-none flex-wrap gap-2 p-0">
            {task.attachments.map((name, index) => (
              <li key={`${index}:${name}`} className="flex items-center gap-1 rounded-md border border-border-subtle px-2 py-0.5 text-sm">
                <FileIcon aria-hidden className="size-3.5 shrink-0" />
                {name}
              </li>
            ))}
          </ul>
        )}
      </Message>
      <Message
        avatar={<Sparkles aria-hidden className="size-3.5" />}
        avatarClass="bg-secondary text-primary"
        meta={
          <>
            <strong className="font-semibold text-foreground">Assistant</strong>
            {task.status === "Queued" && (
              <>
                {" · "}
                <span className="inline-flex items-center gap-1 align-middle text-muted-foreground">
                  <Clock aria-hidden className="size-3" />
                  {ASSISTANT_QUEUED}
                </span>
              </>
            )}
            {task.status === "Working" && (
              <>
                {" · "}
                <span className="inline-flex items-center gap-1 align-middle text-working">
                  <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />
                  working…
                </span>
              </>
            )}
            {task.cost && (
              <span title={`Estimated Cost; ${tokenBreakdown(task.cost)}`} className="font-mono">
                {" "}
                · {usd(task.cost.estimatedUsd)} · {tokens(task.cost)}
              </span>
            )}
            {" · "}
            <Link href={taskActivityHref(task.id)} className="text-link underline underline-offset-2">
              What it looked up
            </Link>
          </>
        }
      >
        <AssistantTaskProgress task={task} />
        {task.result !== undefined && <Markdown source={task.result} renderLink={webLink} compact className="text-sm leading-relaxed" testId="assistant-answer" />}
        {task.failure !== undefined && (
          <div role="status" className="flex items-start gap-1.5 text-sm text-failed">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <Markdown source={`Couldn't do that: ${task.failure}`} renderLink={webLink} compact />
          </div>
        )}
        {task.skippedConnections && task.skippedConnections.length > 0 && (
          <ul aria-label="Skipped MCP connections" className="m-0 flex list-none flex-col gap-1 p-0 text-xs leading-relaxed text-muted-foreground italic">
            {task.skippedConnections.map((connection) => (
              <li key={connection}>{mcpSkippedText(connection)}</li>
            ))}
          </ul>
        )}
        {task.factoryLines?.map((line, index) => (
          // The factory's own lines under the answer (assistant-factory-lines.ts): text, never Markdown.
          <p key={`${index}:${line}`} data-testid="assistant-factory-line" className="m-0 text-xs text-muted-foreground italic">
            {line}
          </p>
        ))}
        {task.skillsUsed && task.skillsUsed.length > 0 && <SkillsUsed skills={task.skillsUsed} />}
        {task.rememberProposals && task.rememberProposals.length > 0 && (
          <ul aria-label={task.rememberProposals.some((proposal) => proposal.change !== undefined) ? "Changes it proposed" : "Facts it proposed"} className="m-0 flex list-none flex-col gap-1.5 p-0">
            {task.rememberProposals.map((proposal) => (
              <RememberProposal key={proposal.id} taskId={task.id} proposal={proposal} />
            ))}
          </ul>
        )}
        {task.skillOffer && <SkillOffer taskId={task.id} offer={task.skillOffer} onDrafting={onDrafting} />}
        <SaveAsSkill task={task} onDrafting={onDrafting} />
        {task.approvals && task.approvals.length > 0 && (
          <ul aria-label="Waiting for your approval or decided" className="m-0 flex list-none flex-col gap-1.5 p-0">
            {task.approvals.map((approval) => (
              <Approval key={approval.itemId} approval={approval} />
            ))}
          </ul>
        )}
      </Message>
    </li>
  );
}

/**
 * Past conversations, the latest active first, each named by its first
 * message: opening one shows it in the chat, and the box continues it.
 */
function PastConversations({ tasks, open, onOpen }: { tasks: readonly AssistantTaskView[]; open: string | undefined; onOpen: (id: string) => void }) {
  const conversations = conversationSummaries(tasks);
  if (conversations.length === 0) return null;
  return (
    <details className="mb-3 rounded-xl border border-border-subtle bg-card px-3 py-2 text-sm">
      <summary className="cursor-pointer text-muted-foreground">Past conversations ({conversations.length})</summary>
      <ul aria-label="Past conversations" className="m-0 mt-2 flex max-h-72 list-none flex-col gap-0.5 overflow-y-auto p-0">
        {conversations.map((conversation) => (
          <li key={conversation.id}>
            <button
              type="button"
              aria-current={conversation.id === open ? "true" : undefined}
              onClick={() => onOpen(conversation.id)}
              className={cn(
                "flex w-full min-w-0 items-baseline gap-2 rounded-md px-2 py-1 text-left hover:bg-secondary",
                conversation.id === open && "bg-secondary font-medium",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{conversationTitle(conversation.first)}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                via {ORIGIN_NAMES[conversation.first.from]}
                {conversation.tasks > 1 && ` · ${conversation.tasks} messages`}
                <time dateTime={conversation.latest.startedAt}> · {new Date(conversation.latest.startedAt).toLocaleString()}</time>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One side of the exchange: an avatar, who and when, then what they said. */
function Message({ avatar, avatarClass, meta, children }: { avatar: ReactNode; avatarClass: string; meta: ReactNode; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span aria-hidden className={cn("flex size-[26px] shrink-0 items-center justify-center rounded-full", avatarClass)}>
        {avatar}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">{meta}</span>
        <div className="flex flex-col gap-2 leading-relaxed">{children}</div>
      </div>
    </div>
  );
}

/** A fact the Assistant proposed (`<remember>`): the model's words as text, with Remember and No until the owner decides. */
function RememberProposal({ taskId, proposal }: { taskId: string; proposal: RememberProposalView }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function decide(remember: boolean) {
    setSending(true);
    const result = await sendCommand({ type: "DecideRememberProposal", taskId, proposalId: proposal.id, remember, from: "ui" });
    setSending(false);
    setError(result.ok ? null : result.error);
  }
  return (
    <li
      aria-label={rememberProposalLine(proposal)}
      className={cn("flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-background px-3 py-2 text-sm", proposal.status === "Waiting" && "border-needs-you/40")}
    >
      <span className="min-w-0 flex-1 break-words">{rememberProposalLine(proposal)}</span>
      {proposal.status === "Waiting" && (
        <span className="flex items-center gap-2">
          <Button size="xs" disabled={sending} onClick={() => void decide(true)}>
            {rememberButtons(proposal).yes}
          </Button>
          <Button size="xs" variant="ghost" disabled={sending} onClick={() => void decide(false)}>
            {rememberButtons(proposal).no}
          </Button>
        </span>
      )}
      {error && (
        <span role="alert" className="w-full text-failed">
          {error}
        </span>
      )}
    </li>
  );
}

const APPROVAL_STATUS: Record<AssistantApprovalView["status"], string> = {
  Waiting: "waiting for you in the Inbox",
  Approved: "approved",
  Writing: "posting on GitHub",
  Calling: "calling the tool",
  Rejected: "rejected",
  Withdrawn: "withdrawn",
  Done: "done",
  Failed: "couldn't be done",
  Unknown: "not known yet",
};

/** An action the Task proposed or an Order it suggested, and where it stands. */
function Approval({ approval }: { approval: AssistantApprovalView }) {
  const what = approval.kind === "AssistantAction" ? "Action" : "Order suggestion";
  const status =
    approval.kind === "OrderSuggestion" && approval.status === "Approved"
      ? "Order started"
      : approval.kind === "OrderSuggestion" && approval.status === "Rejected"
        ? "dismissed"
        : APPROVAL_STATUS[approval.status];
  return (
    <li
      className={cn(
        "rounded-lg border border-border-subtle bg-background px-3 py-2 text-sm",
        approval.status === "Waiting" && "border-needs-you/40",
      )}
    >
      {what}: {approval.summary} (
      {approval.status === "Waiting" ? (
        <Link href="/inbox" className="text-link underline underline-offset-2">
          {status}
        </Link>
      ) : (
        status
      )}
      )
      {approval.orderId && (
        <>
          {" "}
          <Link href={`/orders/${approval.orderId}`} className="text-link underline underline-offset-2">
            Open the Order
          </Link>
        </>
      )}
      {approval.detail &&
        (approval.mcp !== undefined && approval.status === "Done" ? (
          // A tool's answer: a third party's text, shown as it came, never as Markdown.
          <pre className="mt-1 max-h-[320px] overflow-auto font-sans text-sm whitespace-pre-wrap" data-testid="mcp-answer">
            {approval.detail}
          </pre>
        ) : (
          <Markdown source={approval.detail} renderLink={webLink} compact className="mt-1" />
        ))}
      {isGitHubLink(approval.url) && (
        <>
          {" "}
          <a href={approval.url} target="_blank" rel="noreferrer" className="text-link underline underline-offset-2">
            Open it on GitHub
          </a>
        </>
      )}
    </li>
  );
}

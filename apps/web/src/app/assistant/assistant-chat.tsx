"use client";

import type { AssistantApprovalView, AssistantTaskView, Surface } from "@software-factory/foreman";
import { CircleAlert, LoaderCircle, Sparkles, User } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useForemanOrders } from "@/hooks/use-foreman";
import { cn } from "@/lib/utils";
import { tokenBreakdown, tokens, usd } from "../cost-format";
import { sendCommand } from "../send-command";

const SURFACE_LABELS: Record<Surface, string> = { slack: "Slack", ui: "UI" };

/**
 * The Assistant chat: every Assistant Task, from either Surface, oldest first,
 * and the box to ask a new one, pinned to the bottom. ⌘↵ (Ctrl+↵) asks.
 */
export function AssistantChat() {
  const { assistantTasks, status } = useForemanOrders();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  // A new Task (or the first snapshot) brings the latest into view, as a chat does.
  const seen = useRef(0);
  useEffect(() => {
    if (assistantTasks.length > seen.current) form.current?.scrollIntoView({ block: "end" });
    seen.current = assistantTasks.length;
  }, [assistantTasks.length]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "StartAssistantTask", text, from: "ui" });
    if (result.ok) setText("");
    else setError(result.error);
    setSending(false);
  }

  function sendOnModEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.current?.requestSubmit();
    }
  }

  return (
    <section aria-labelledby="assistant-tasks-heading" className="flex min-h-[calc(100dvh-160px)] min-w-0 flex-col">
      <header className="flex items-center justify-between gap-3 pb-2">
        <h2 id="assistant-tasks-heading" className="m-0 text-2xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          Tasks
        </h2>
        <span className="text-xs text-muted-foreground" data-testid="assistant-status">
          {status}
        </span>
      </header>
      <div className="flex-1">
        {assistantTasks.length === 0 ? (
          <p className="m-0 rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            No Assistant Tasks yet. Ask it something below, or mention it in Slack.
          </p>
        ) : (
          <ol aria-label="Assistant Tasks" className="m-0 flex list-none flex-col rounded-xl border border-border-subtle bg-card p-0">
            {assistantTasks.map((task) => (
              <AssistantTask key={task.id} task={task} />
            ))}
          </ol>
        )}
      </div>
      <form
        ref={form}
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
          onKeyDown={sendOnModEnter}
          rows={3}
          placeholder="Ask the Assistant to look something up…"
          aria-describedby="assistant-ask-hint"
          className="resize-y"
        />
        {error && (
          <p role="alert" className="m-0 flex items-center gap-1.5 text-sm text-failed">
            <CircleAlert aria-hidden className="size-4 shrink-0" />
            {error}
          </p>
        )}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={sending}>
            Ask
          </Button>
          <span id="assistant-ask-hint" className="text-xs text-muted-foreground">
            <kbd className="rounded-sm border border-input px-1 py-px">⌘↵</kbd> to send
          </span>
        </div>
      </form>
    </section>
  );
}

function AssistantTask({ task }: { task: AssistantTaskView }) {
  return (
    <li className="flex flex-col gap-4 border-b border-border-subtle px-[18px] py-4 last:border-0">
      <Message
        avatar={<User aria-hidden className="size-3.5" />}
        avatarClass="bg-primary text-primary-foreground"
        meta={
          <>
            <strong className="font-semibold text-foreground">Owner</strong> · via {SURFACE_LABELS[task.from]}
            <time dateTime={task.startedAt}> · {new Date(task.startedAt).toLocaleString()}</time>
          </>
        }
      >
        <p className="m-0 whitespace-pre-wrap">{task.text}</p>
      </Message>
      <Message
        avatar={<Sparkles aria-hidden className="size-3.5" />}
        avatarClass="bg-secondary text-primary"
        meta={
          <>
            <strong className="font-semibold text-foreground">Assistant</strong>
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
          </>
        }
      >
        {task.result !== undefined && <p className="m-0 whitespace-pre-wrap">{task.result}</p>}
        {task.failure !== undefined && (
          <p role="status" className="m-0 flex items-center gap-1.5 text-failed">
            <CircleAlert aria-hidden className="size-4 shrink-0" />
            Couldn&apos;t do that: {task.failure}
          </p>
        )}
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

const APPROVAL_STATUS: Record<AssistantApprovalView["status"], string> = {
  Waiting: "waiting for you in the Inbox",
  Approved: "approved",
  Rejected: "rejected",
  Done: "done",
  Failed: "couldn't be done",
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
      {approval.detail && <>. {approval.detail}</>}
    </li>
  );
}

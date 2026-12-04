"use client";

import type { DecisionItemKind, ForemanCommand, InboxItem, MergeGateReturn } from "@software-factory/foreman";
import {
  choiceText,
  decisionLabels,
  isAnswerItem,
  MERGE_GATE_RETURN_LABELS,
  MERGE_GATE_RETURNS,
  rejectionPrompt,
} from "@software-factory/foreman/client";
import { useId, useImperativeHandle, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";

/** What the Inbox's keys do to the selected item's controls: A, R and E. */
export interface ItemControlsHandle {
  /** Takes the approve-type decision (A). */
  approve(): void;
  /** Opens the reject comment box (R); never rejects by itself. */
  reject(): void;
  /** Focuses the answer box (E). */
  answer(): void;
}

export const FIELD_CLASS =
  "w-full rounded-lg border border-input bg-background px-3 py-2.5 text-base text-foreground placeholder:text-muted-foreground";

/**
 * The selected item's controls, as INBOX_RESOLUTION says for its kind: an
 * answer box, or approve and reject, where rejecting always opens a comment
 * box first. `onResolved` runs once the Foreman accepted the owner's answer
 * or decision.
 */
export function ItemControls({
  item,
  onResolved,
  ref,
}: {
  item: InboxItem;
  onResolved: (itemId: string) => void;
  ref?: Ref<ItemControlsHandle> | undefined;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[12.5px] text-muted-foreground">{choiceText(item)}</p>
      {isAnswerItem(item) ? (
        <AnswerForm itemId={item.id} onResolved={onResolved} ref={ref} />
      ) : (
        <Decision item={item} onResolved={onResolved} ref={ref} />
      )}
    </div>
  );
}

/** A key's hint on its button; the button names the key in aria-keyshortcuts. */
function KeyHint({ children, className }: { children: string; className?: string }) {
  return (
    <kbd aria-hidden className={cn("rounded-sm border border-current/25 px-[5px] opacity-75", className)}>
      {children}
    </kbd>
  );
}

/** ⌘↵ or Ctrl+↵ sends the form a textarea is in. */
function submitOnModEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
}

/** Sends a command, keeping its error to show inline. The toast comes from sendCommand. */
function useSend(onDone: () => void) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(command: ForemanCommand) {
    setSending(true);
    setError(null);
    const result = await sendCommand(command);
    setSending(false);
    if (result.ok) onDone();
    else setError(result.error);
  }
  return { sending, error, send };
}

function ErrorLine({ error }: { error: string | null }) {
  return error === null ? null : (
    <p role="alert" className="m-0 text-sm text-failed">
      {error}
    </p>
  );
}

/** Answers a Question or the seam check, which resumes the waiting Run. */
function AnswerForm({ itemId, onResolved, ref }: { itemId: string; onResolved: (itemId: string) => void; ref?: Ref<ItemControlsHandle> | undefined }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const { sending, error, send } = useSend(() => onResolved(itemId));
  useImperativeHandle(ref, () => ({ approve() {}, reject() {}, answer: () => box.current?.focus() }), []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send({ type: "AnswerQuestion", itemId, text, from: "ui" });
  }

  return (
    <form onSubmit={submit} aria-label="Answer the Question" className="flex flex-col gap-3">
      <textarea
        ref={box}
        aria-label="Your answer"
        aria-keyshortcuts="E"
        placeholder="Answer the agent…"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={submitOnModEnter}
        rows={3}
        required
        className={cn(FIELD_CLASS, "resize-y")}
      />
      <ErrorLine error={error} />
      <div className="flex gap-2.5">
        <Button type="submit" disabled={sending}>
          Send answer <KeyHint>⌘↵</KeyHint>
        </Button>
      </div>
    </form>
  );
}

type DecisionItem = InboxItem & { readonly kind: DecisionItemKind };

/**
 * Approve, or reject with the owner's comment: reject opens a comment box
 * first, and a merge Gate's also asks where the Order goes. An Order
 * suggestion's request and Target Repo are fields the owner can rewrite
 * before starting it.
 */
function Decision({ item, onResolved, ref }: { item: DecisionItem; onResolved: (itemId: string) => void; ref?: Ref<ItemControlsHandle> | undefined }) {
  const labels = decisionLabels(item);
  const suggestion = item.kind === "OrderSuggestion" ? item.suggestion : undefined;
  const [request, setRequest] = useState(suggestion?.request ?? "");
  const [targetRepo, setTargetRepo] = useState(suggestion?.targetRepo ?? "");
  const [rejecting, setRejecting] = useState(false);
  const fields = useRef<HTMLFormElement>(null);
  const { sending, error, send } = useSend(() => onResolved(item.id));

  function approve() {
    if (sending) return;
    if (fields.current && !fields.current.reportValidity()) return;
    void send({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "approve",
      ...(suggestion && { request, targetRepo }),
      from: "ui",
    });
  }

  useImperativeHandle(ref, () => ({ approve, reject: () => setRejecting(true), answer() {} }));

  return (
    <div className="flex flex-col gap-3">
      {suggestion && (
        <form
          ref={fields}
          aria-label="The suggested Order"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            approve();
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Request
            <textarea value={request} onChange={(event) => setRequest(event.target.value)} rows={3} required className={cn(FIELD_CLASS, "resize-y")} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Target Repo
            <input
              value={targetRepo}
              onChange={(event) => setTargetRepo(event.target.value)}
              placeholder="owner/name or ~/path/to/repo"
              required
              className={cn(FIELD_CLASS, "font-mono text-sm")}
            />
          </label>
        </form>
      )}
      {rejecting ? (
        <RejectForm item={item} label={labels.reject} onCancel={() => setRejecting(false)} onResolved={onResolved} />
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <Button type="button" onClick={approve} disabled={sending} aria-keyshortcuts="A" className="bg-done text-on-state hover:bg-done/90">
            {labels.approve} <KeyHint>A</KeyHint>
          </Button>
          <Button type="button" variant="outline" onClick={() => setRejecting(true)} disabled={sending} aria-keyshortcuts="R">
            {labels.reject}… <KeyHint className="text-muted-foreground">R</KeyHint>
          </Button>
        </div>
      )}
      <ErrorLine error={error} />
    </div>
  );
}

/** The comment box every rejection goes through; a merge Gate's also asks where the Order goes. */
function RejectForm({
  item,
  label,
  onCancel,
  onResolved,
}: {
  item: DecisionItem;
  label: string;
  onCancel: () => void;
  onResolved: (itemId: string) => void;
}) {
  const [comment, setComment] = useState("");
  const [backTo, setBackTo] = useState<MergeGateReturn | undefined>(undefined);
  const { sending, error, send } = useSend(() => onResolved(item.id));
  const legend = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "reject",
      comment,
      ...(backTo !== undefined && { backTo }),
      from: "ui",
    });
  }

  return (
    <form onSubmit={submit} aria-label={`${label} with a comment`} className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-card p-4">
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {rejectionPrompt(item.kind)}
        <textarea
          // R opens this box to be typed in straight away.
          autoFocus
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onCancel();
            submitOnModEnter(event);
          }}
          rows={3}
          required
          className={cn(FIELD_CLASS, "resize-y")}
        />
      </label>
      {item.kind === "MergeGate" && (
        <fieldset aria-labelledby={legend} className="m-0 flex flex-col gap-1.5 border-0 p-0">
          <legend id={legend} className="mb-1 p-0 text-xs text-muted-foreground">
            Where should the Order go?
          </legend>
          {MERGE_GATE_RETURNS.map((choice) => (
            <label key={choice} className="flex items-center gap-2 text-sm">
              <input type="radio" name={`back-to-${item.id}`} value={choice} checked={backTo === choice} onChange={() => setBackTo(choice)} required />
              {MERGE_GATE_RETURN_LABELS[choice]}
            </label>
          ))}
        </fieldset>
      )}
      <ErrorLine error={error} />
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" variant="destructive" disabled={sending}>
          {label}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Not now
        </Button>
      </div>
    </form>
  );
}

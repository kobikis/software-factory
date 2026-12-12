"use client";

import type { DecisionItemKind, ForemanCommand, InboxItem, LessonTags, MergeGateReturn } from "@software-factory/foreman";
import {
  choiceText,
  decisionLabels,
  isAimedLesson,
  isAnswerItem,
  lessonTags,
  MERGE_GATE_RETURN_LABELS,
  offersConflictResolution,
  offersReject,
  RESOLVE_CONFLICT_LABEL,
  rejectIsAWayOn,
  MERGE_GATE_RETURNS,
  rejectionComment,
  rejectionConfirmation,
  rejectionPrompt,
} from "@software-factory/foreman/client";
import { useId, useImperativeHandle, useRef, useState, type FormEvent, type Ref } from "react";
import { SendKeysHint } from "@/components/send-keys-hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { submitOnEnter } from "@/lib/field-submit";
import { ariaKeyShortcuts, keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { parseCostCap } from "@/lib/new-order";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";
import { LessonTagsFields } from "./lesson-tags-fields";

/** What the Inbox's keys do to the selected item's controls: A, R and E. */
export interface ItemControlsHandle {
  /** The item these controls decide, so a key acts only on the item the URL selects. */
  readonly itemId: string;
  /** A: the first press readies the approve-type decision (focused, highlighted, saying how to confirm); the second takes it. */
  approve(): void;
  /** R: opens the reject comment box, or the confirmation for a kind that takes no comment; never rejects by itself. */
  reject(): void;
  /** E: focuses the answer box. */
  answer(): void;
  /** Focuses the item's decision, the approve-type button or the answer box, without taking it (the command menu). */
  focusDecision(): void;
}

/**
 * The selected item's controls, as INBOX_RESOLUTION says for its kind: an
 * answer box, or approve and reject. Rejecting opens a comment box where the
 * Foreman uses the comment (rejectionComment), and otherwise asks to confirm.
 * `onResolved` runs once the Foreman accepted the owner's answer or decision.
 */
export function ItemControls({
  item,
  subject,
  onResolved,
  ref,
}: {
  item: InboxItem;
  /** What the item is about, for the confirmation of a rejection: inboxItemSubject. */
  subject: string;
  onResolved: (itemId: string) => void;
  ref?: Ref<ItemControlsHandle> | undefined;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-xs text-muted-foreground">{choiceText(item)}</p>
      {isAnswerItem(item) ? (
        <AnswerForm itemId={item.id} onResolved={onResolved} ref={ref} />
      ) : (
        <Decision item={item} subject={subject} onResolved={onResolved} ref={ref} />
      )}
    </div>
  );
}

/** A key's hint on its button, from the shortcut registry; the button names the key in aria-keyshortcuts. */
function KeyHint({ keys, className }: { keys: readonly string[]; className?: string }) {
  return (
    <kbd aria-hidden className={cn("rounded-sm border border-current/25 px-[5px] opacity-75", className)}>
      {keyHints(keys).join(" ")}
    </kbd>
  );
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
  const hint = useId();
  const { sending, error, send } = useSend(() => onResolved(itemId));
  useImperativeHandle(ref, () => ({ itemId, approve() {}, reject() {}, answer: () => box.current?.focus(), focusDecision: () => box.current?.focus() }), [itemId]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send({ type: "AnswerQuestion", itemId, text, from: "ui" });
  }

  return (
    <form onSubmit={submit} aria-label="Answer the Question" className="flex flex-col gap-3">
      <Textarea
        ref={box}
        aria-label="Your answer"
        aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.inboxAnswer.keys)}
        placeholder="Answer the agent…"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={submitOnEnter}
        rows={3}
        required
        aria-describedby={hint}
        className="resize-y"
      />
      <SendKeysHint id={hint} className="-mt-1.5" />
      <ErrorLine error={error} />
      <div className="flex gap-2.5">
        <Button type="submit" disabled={sending}>
          Send answer <KeyHint keys={SHORTCUTS.chatSend.keys} />
        </Button>
      </div>
    </form>
  );
}

type DecisionItem = InboxItem & { readonly kind: DecisionItemKind };

/**
 * Approve, or reject: reject opens a comment box first where the comment is
 * used (a merge Gate's also asks where the Order goes), or a confirmation
 * where it isn't. A readies the approve-type button before taking it. An
 * Order suggestion's request and Target Repo are fields the owner can rewrite
 * before starting it, and a Brain lesson's audience and areas before approving it.
 */
function Decision({
  item,
  subject,
  onResolved,
  ref,
}: {
  item: DecisionItem;
  subject: string;
  onResolved: (itemId: string) => void;
  ref?: Ref<ItemControlsHandle> | undefined;
}) {
  const labels = decisionLabels(item);
  const suggestion = item.kind === "OrderSuggestion" ? item.suggestion : undefined;
  const [request, setRequest] = useState(suggestion?.request ?? "");
  const [targetRepo, setTargetRepo] = useState(suggestion?.targetRepo ?? "");
  const brainLesson = item.kind === "BrainChange" && isAimedLesson(item.proposal) ? item.proposal : undefined;
  const [tags, setTags] = useState<LessonTags>(lessonTags(brainLesson ?? {}));
  const specGate = item.kind === "SpecGate";
  /** The spec Gate's optional ceiling, as typed: empty leaves the cap to the estimate. */
  const [ceiling, setCeiling] = useState("");
  const [ceilingError, setCeilingError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  /** A was pressed once: the approve-type button waits for A again or Enter. */
  const [armed, setArmed] = useState(false);
  const fields = useRef<HTMLFormElement>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const requestHint = useId();
  const ceilingHint = useId();
  const { sending, error, send } = useSend(() => onResolved(item.id));

  function approve() {
    if (sending) return;
    if (fields.current && !fields.current.reportValidity()) return;
    const cap = specGate ? parseCostCap(ceiling) : { ok: true as const, capUsd: undefined };
    setCeilingError(cap.ok ? null : cap.error);
    if (!cap.ok) return;
    void send({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "approve",
      ...(suggestion && { request, targetRepo }),
      ...(brainLesson && { audience: tags.audience, areas: tags.areas }),
      ...(cap.capUsd !== undefined && { capUsd: cap.capUsd }),
      from: "ui",
    });
  }

  /** Resolve the conflict, on a Ticket stopped because its conflict pass left the same conflict: one more conflict pass. */
  function resolveConflict() {
    if (sending) return;
    void send({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", resolveConflict: true, from: "ui" });
  }

  function approveFromKey() {
    if (armed) return approve();
    setArmed(true);
    approveButton.current?.focus();
  }

  const rejectable = offersReject(item);

  useImperativeHandle(ref, () => ({
    itemId: item.id,
    approve: approveFromKey,
    // The Base image's failed build has Retry only: no reject for R to open.
    reject: () => rejectable && setRejecting(true),
    answer() {},
    focusDecision: () => approveButton.current?.focus(),
  }));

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
          <Label>
            Request
            <Textarea
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              onKeyDown={submitOnEnter}
              rows={3}
              required
              aria-describedby={requestHint}
              className="resize-y"
            />
          </Label>
          <SendKeysHint id={requestHint} className="-mt-1.5" />
          <Label>
            Target Repo
            <Input
              value={targetRepo}
              onChange={(event) => setTargetRepo(event.target.value)}
              placeholder="owner/name or ~/path/to/repo"
              required
              className="font-mono"
            />
          </Label>
        </form>
      )}
      {brainLesson && <LessonTagsFields tags={tags} onChange={setTags} />}
      {specGate && (
        <form
          ref={fields}
          aria-label="The Order's budget"
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            approve();
          }}
        >
          <Label>
            Ceiling (optional)
            <Input
              value={ceiling}
              onChange={(event) => setCeiling(event.target.value)}
              inputMode="decimal"
              placeholder="e.g. $40"
              aria-describedby={ceilingHint}
              aria-invalid={ceilingError !== null || undefined}
              className="max-w-40 tabular-nums"
            />
          </Label>
          <p id={ceilingHint} className="m-0 text-xs text-muted-foreground">
            The Order&apos;s cap from approval on. Leave it empty to set the cap from the estimate when the Tickets are cut.
          </p>
          <ErrorLine error={ceilingError} />
        </form>
      )}
      {rejecting ? (
        rejectionComment(item.kind) === "none" ? (
          <ConfirmReject item={item} subject={subject} onCancel={() => setRejecting(false)} onResolved={onResolved} />
        ) : (
          <RejectForm item={item} label={labels.reject} onCancel={() => setRejecting(false)} onResolved={onResolved} />
        )
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              ref={approveButton}
              type="button"
              onClick={approve}
              onKeyDown={(event) => {
                if (event.key === "Escape" && armed) {
                  event.preventDefault();
                  setArmed(false);
                }
              }}
              onBlur={() => setArmed(false)}
              disabled={sending}
              aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.inboxApprove.keys)}
              aria-describedby={armed ? hint : undefined}
              data-armed={armed || undefined}
              className="bg-done text-on-state hover:bg-done/90 data-armed:ring-[3px] data-armed:ring-done/50 data-armed:ring-offset-2 data-armed:ring-offset-background"
            >
              {labels.approve} <KeyHint keys={SHORTCUTS.inboxApprove.keys} />
            </Button>
            {offersConflictResolution(item) && (
              <Button type="button" variant="outline" onClick={resolveConflict} disabled={sending}>
                {RESOLVE_CONFLICT_LABEL}
              </Button>
            )}
            {rejectable && (
              <Button type="button" variant="outline" onClick={() => setRejecting(true)} disabled={sending} aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.inboxReject.keys)}>
                {labels.reject}… <KeyHint keys={SHORTCUTS.inboxReject.keys} className="text-muted-foreground" />
              </Button>
            )}
          </div>
          {armed && (
            <p id={hint} role="status" className="m-0 text-xs text-done">
              Press A again or Enter to {labels.approve.toLowerCase()}, Esc to cancel.
            </p>
          )}
        </div>
      )}
      <ErrorLine error={error} />
    </div>
  );
}

/** Sends the owner's rejection, then hands the item on. */
function useReject(item: DecisionItem, onResolved: (itemId: string) => void) {
  const { sending, error, send } = useSend(() => onResolved(item.id));
  function reject(fields: { comment?: string; backTo?: MergeGateReturn } = {}) {
    void send({
      type: "ResolveInboxItem",
      itemId: item.id,
      decision: "reject",
      ...(fields.comment !== undefined && fields.comment.trim() !== "" && { comment: fields.comment }),
      ...(fields.backTo !== undefined && { backTo: fields.backTo }),
      from: "ui",
    });
  }
  return { sending, error, reject };
}

/** The comment box a rejection goes through where the Foreman uses the comment; a merge Gate's also asks where the Order goes. */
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
  const { sending, error, reject } = useReject(item, onResolved);
  const required = rejectionComment(item.kind) === "required";
  const legend = useId();
  const hint = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    reject({ comment, ...(backTo !== undefined && { backTo }) });
  }

  return (
    <form onSubmit={submit} aria-label={`${label} with a comment`} className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-card p-4">
      <Label>
        {rejectionPrompt(item.kind)}
        <Textarea
          // R opens this box to be typed in straight away.
          autoFocus
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onCancel();
            submitOnEnter(event);
          }}
          rows={3}
          required={required}
          aria-describedby={hint}
          className="resize-y"
        />
      </Label>
      <SendKeysHint id={hint} className="-mt-1.5" />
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

/** A rejection the Foreman takes no comment for (Stop on a cap, Cancel a new repo, …): one question to confirm it, as Slack's button acts. */
function ConfirmReject({
  item,
  subject,
  onCancel,
  onResolved,
}: {
  item: DecisionItem;
  subject: string;
  onCancel: () => void;
  onResolved: (itemId: string) => void;
}) {
  const { question, action } = rejectionConfirmation(item, subject);
  const { sending, error, reject } = useReject(item, onResolved);
  const heading = useId();
  return (
    <form
      aria-labelledby={heading}
      onSubmit={(event) => {
        event.preventDefault();
        reject();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onCancel();
      }}
      className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-card p-4"
    >
      <p id={heading} className="m-0 font-medium">
        {question}
      </p>
      <ErrorLine error={error} />
      <div className="flex flex-wrap gap-2.5">
        {/* R opens this to be confirmed straight away: Enter confirms, Esc or Not now cancels. */}
        {/* Use the base image on a repo's failed image build or old-form Dockerfile is a way on, not a refusal. */}
        <Button type="submit" variant={rejectIsAWayOn(item) ? "default" : "destructive"} disabled={sending} autoFocus>
          {action}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Not now
        </Button>
      </div>
    </form>
  );
}

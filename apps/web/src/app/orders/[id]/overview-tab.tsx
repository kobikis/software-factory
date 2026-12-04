"use client";

import type { Check, ConversationMessage, OrderView, SeamCheckItem, Surface } from "@software-factory/foreman";
import { deliveredBranchText, isOpenOrder, mergeGateDeliveredText, orderWaitingOn, pullRequestName, specSummary } from "@software-factory/foreman/client";
import { useState, type FormEvent } from "react";
import { Markdown, type LinkRenderer } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useForemanOrders } from "@/hooks/use-foreman";
import { cn } from "@/lib/utils";
import { InboxWords } from "../../inbox-words";
import { sendCommand } from "../../send-command";
import { Card, useNow, whenText } from "./parts";

/** The spec, the merge Gate's PR once there is one, and the conversation with the PM and its reply box. */
export function OverviewTab({ order }: { order: OrderView }) {
  return (
    <div className="flex flex-col gap-4">
      {order.spec ? <SpecCard order={order} spec={order.spec} /> : null}
      {order.mergeGate && <MergeGateCard order={order} mergeGate={order.mergeGate} />}
      <Conversation order={order} />
    </div>
  );
}

function SpecCard({ order, spec }: { order: OrderView; spec: NonNullable<OrderView["spec"]> }) {
  const summary = specSummary(spec.body);
  return (
    <Card className="flex flex-col gap-2.5 px-[18px] py-4">
      <section aria-labelledby="spec-heading" className="flex flex-col gap-2.5">
        <h2 id="spec-heading" className="m-0 text-sm font-semibold text-muted-foreground">
          Spec
        </h2>
        <p className="m-0 font-medium">{spec.title}</p>
        {summary !== "" && <p className="m-0 leading-relaxed text-foreground/85">{summary}</p>}
        <a href={spec.url} target="_blank" rel="noreferrer" className="w-fit text-[12.5px] text-link">
          Spec #{spec.ticketId} on the tracker
        </a>
        <details open={order.phase === "SpecGate"} className="text-[12.5px]">
          <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">The full spec</summary>
          <div data-testid="spec-body" className="mt-2 max-h-[560px] overflow-auto rounded-lg border border-border-subtle bg-background p-4">
            <Markdown source={spec.body} renderLink={externalLink} className="text-sm" />
          </div>
        </details>
      </section>
    </Card>
  );
}

/** The spec's links open where they point, in a new tab. */
const externalLink: LinkRenderer = (href, content) => (
  <a href={href} target="_blank" rel="noreferrer" className="text-link">
    {content}
  </a>
);

function MergeGateCard({ order, mergeGate }: { order: OrderView; mergeGate: NonNullable<OrderView["mergeGate"]> }) {
  // Set when the merge Gate's pull request is a Delivered branch, on a Local repo.
  const delivered = mergeGate.pullRequest.delivered;
  return (
    <Card className="px-[18px] py-4">
      <section aria-labelledby="merge-pr-heading" className="flex flex-col gap-2.5 [&_code]:font-mono [&_code]:text-xs">
        <h2 id="merge-pr-heading" className="m-0 text-sm font-semibold text-muted-foreground">
          {delivered ? "Delivered branch" : "Merge PR"}
        </h2>
        {delivered ? (
          <p data-testid="merge-pr" className="m-0 leading-relaxed">
            <InboxWords text={mergeGateDeliveredText(delivered)} /> <InboxWords text={deliveredBranchText(delivered)} />{" "}
            <code>{delivered.mergeCommand}</code>
          </p>
        ) : (
          <p className="m-0">
            <a href={mergeGate.pullRequest.url} target="_blank" rel="noreferrer" data-testid="merge-pr" className="text-link">
              {pullRequestName(mergeGate.pullRequest)}
            </a>{" "}
            from <code>{order.integrationBranch}</code> to main
          </p>
        )}
        {mergeGate.checking && <p className="m-0 text-[12.5px] text-muted-foreground">Waiting for its Checks…</p>}
        <ChecksList checks={mergeGate.checks} />
      </section>
    </Card>
  );
}

const CHECK_TONES: Readonly<Record<Check["state"], string>> = {
  passed: "text-done",
  failed: "text-failed",
  pending: "text-needs-you",
};

/** The PR's Checks, each linked when the host gave a link; a failed one the factory ran itself shows why and its output. */
function ChecksList({ checks }: { checks: readonly Check[] }) {
  if (checks.length === 0) {
    return (
      <p data-testid="checks" className="m-0 text-[12.5px] text-muted-foreground">
        No Checks on this repo.
      </p>
    );
  }
  return (
    <ul aria-label="Checks" data-testid="checks" className="m-0 flex list-none flex-col gap-1.5 p-0 text-[12.5px]">
      {checks.map((check) => (
        <li key={check.name}>
          {check.url ? (
            <a href={check.url} target="_blank" rel="noreferrer" className="text-link">
              {check.name}
            </a>
          ) : (
            check.name
          )}
          :{" "}
          <span data-testid="check-state" className={cn("font-medium", CHECK_TONES[check.state])}>
            {check.state}
          </span>
          {check.reason && <p className="m-0 text-muted-foreground">{check.reason}</p>}
          {check.output && (
            <details open={check.state === "failed"}>
              <summary className="cursor-pointer text-muted-foreground">Output</summary>
              <pre data-testid="check-output" className="mt-1 max-h-72 overflow-auto rounded-lg bg-background p-2 font-mono text-xs whitespace-pre-wrap">
                {check.output}
              </pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

const SURFACE_LABELS: Readonly<Record<Surface, string>> = { slack: "Slack", ui: "UI" };
const AUTHORS = {
  Owner: { name: "You", initials: "You", avatar: "bg-primary text-primary-foreground" },
  PM: { name: "PM", initials: "PM", avatar: "bg-grilling text-on-state" },
  Factory: { name: "Factory", initials: "F", avatar: "bg-muted-foreground text-on-state" },
} as const;

/** The conversation with the PM, oldest first, then the PM's open seam check, then the reply box when the Order waits on an answer. */
function Conversation({ order }: { order: OrderView }) {
  const { inbox } = useForemanOrders();
  const now = useNow(60_000);
  const waiting = orderWaitingOn(order, inbox);
  const seamCheck = inbox.find((item): item is SeamCheckItem => item.kind === "SeamCheck" && item.orderId === order.id);
  const empty = order.conversation.length === 0 && !seamCheck;
  return (
    <Card className="flex flex-col">
      <section aria-labelledby="conversation-heading">
        <h2 id="conversation-heading" className="m-0 border-b border-border-subtle px-[18px] py-3.5 text-sm font-semibold text-muted-foreground">
          Conversation
        </h2>
        {empty ? (
          <p className="m-0 px-[18px] py-3.5 text-muted-foreground">Nothing said yet. The PM&apos;s questions appear here as it grills the request.</p>
        ) : (
          <ol aria-label="Conversation" className="m-0 list-none p-0">
            {order.conversation.map((message) => (
              <Message key={message.id} message={message} now={now} />
            ))}
            {seamCheck && <SeamCheckMessage item={seamCheck} now={now} />}
          </ol>
        )}
        {isOpenOrder(order) && waiting.answerHere && (
          <ReplyBox orderId={order.id} placeholder={waiting.item ? "Answer the question…" : "Reply to the PM…"} />
        )}
      </section>
    </Card>
  );
}

function MessageFrame({ author, meta, children }: { author: keyof typeof AUTHORS; meta: string; children: React.ReactNode }) {
  const who = AUTHORS[author];
  return (
    <li className="flex gap-3 border-b border-border-subtle/70 px-[18px] py-3.5 last:border-b-0">
      <span aria-hidden className={cn("flex size-[26px] shrink-0 items-center justify-center rounded-full text-[10px] font-bold", who.avatar)}>
        {who.initials}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          <strong data-testid="author" className="font-semibold text-foreground">
            {who.name}
          </strong>
          {meta}
        </span>
        {children}
      </div>
    </li>
  );
}

function Message({ message, now }: { message: ConversationMessage; now: Date }) {
  const via = message.from && message.author === "Owner" ? ` · via ${SURFACE_LABELS[message.from]}` : "";
  return (
    <MessageFrame author={message.author} meta={`${via} · ${whenText(message.at, now)}`}>
      {message.round && <strong className="font-semibold">Grilling round {message.round.number}</strong>}
      {message.text && <p className="m-0 leading-relaxed whitespace-pre-wrap text-foreground/90">{message.text}</p>}
      {message.round && <Questions questions={message.round.questions.map(({ number, question, recommendedAnswer }) => ({ number, question, recommendedAnswer }))} />}
    </MessageFrame>
  );
}

/** to-spec's seam check: the PM asks while it writes the spec. It waits in the Inbox too; the reply box answers it. */
function SeamCheckMessage({ item, now }: { item: SeamCheckItem; now: Date }) {
  return (
    <MessageFrame author="PM" meta={` · ${whenText(item.openedAt, now)}`}>
      <strong className="font-semibold">Seam check</strong>
      {item.preamble && <p className="m-0 leading-relaxed text-foreground/90">{item.preamble}</p>}
      <Questions questions={item.questions.map((question, index) => ({ number: index + 1, ...question }))} />
    </MessageFrame>
  );
}

function Questions({ questions }: { questions: readonly { number: number; question: string; recommendedAnswer?: string | undefined }[] }) {
  return (
    <div className="flex flex-col gap-2">
      {questions.map((question) => (
        <div key={question.number}>
          <p className="m-0 leading-relaxed">
            <strong>{question.number}.</strong> {question.question}
          </p>
          {question.recommendedAnswer !== undefined && (
            <p className="m-0 text-[12.5px] text-muted-foreground">Recommended: {question.recommendedAnswer}</p>
          )}
        </div>
      ))}
    </div>
  );
}

/** Sends `Answer`: the grilling round's answers, or the Order's one open Question or seam check. */
function ReplyBox({ orderId, placeholder }: { orderId: string; placeholder: string }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "Answer", orderId, text, from: "ui" });
    if (result.ok) setText("");
    else setError(result.error);
    setSending(false);
  }

  return (
    <form id="reply" onSubmit={submit} aria-label="Answer the PM" className="flex flex-col gap-2 border-t border-border-subtle px-[18px] py-3">
      <div className="flex items-end gap-2">
        <label htmlFor="reply-text" className="sr-only">
          Your answer
        </label>
        <Textarea
          id="reply-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit();
          }}
          rows={2}
          placeholder={placeholder}
          className="min-h-[34px] grow resize-y py-2 text-sm"
        />
        <Button type="submit" variant="secondary" size="sm" disabled={sending || text.trim() === ""}>
          Send answer
        </Button>
      </div>
      {error && (
        <p role="alert" className="m-0 text-[12.5px] text-failed">
          {error}
        </p>
      )}
    </form>
  );
}

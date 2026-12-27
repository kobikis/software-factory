"use client";

import type { Check, ConversationMessage, OrderView, ProposedRepo, ProposedRepoDecision, RepoGateRow, SeamCheckItem } from "@software-factory/foreman";
import {
  deliveredBranchText,
  isOpenOrder,
  mergeGateDeliveredText,
  ORIGIN_NAMES,
  orderRepoGates,
  orderWaitingOn,
  proposedRepoOf,
  pullRequestName,
  smallOrderText,
  specSummary,
} from "@software-factory/foreman/client";
import { useId, useState, type FormEvent } from "react";
import { Markdown, webLink } from "@/components/markdown";
import { SendKeysHint } from "@/components/send-keys-hint";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useForemanOrders } from "@/hooks/use-foreman";
import { submitOnEnter } from "@/lib/field-submit";
import { GLANCE_TONES, TONE_CLASSES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { InboxWords } from "../../inbox-words";
import { sendCommand } from "../../send-command";
import { Card, useNow, whenText } from "./parts";

/**
 * The spec, the merge Gate's PR once there is one (a multi-repo Order's
 * Gates side by side, one per Target Repo, once Building starts), and the
 * conversation with the PM and its reply box.
 */
export function OverviewTab({ order }: { order: OrderView }) {
  const repoGates = orderRepoGates(order);
  return (
    <div className="flex flex-col gap-4">
      {order.spec ? <SpecCard order={order} spec={order.spec} /> : null}
      {order.mergeGate && <MergeGateCard order={order} mergeGate={order.mergeGate} />}
      {repoGates.length > 0 && (order.integrationBranch !== undefined || order.mergeGates !== undefined) && <RepoGatesCard gates={repoGates} />}
      <Conversation order={order} />
    </div>
  );
}

function SpecCard({ order, spec }: { order: OrderView; spec: NonNullable<OrderView["spec"]> }) {
  const summary = specSummary(spec.body);
  const small = smallOrderText(order);
  return (
    <Card className="flex flex-col gap-2.5 px-[18px] py-4">
      <section aria-labelledby="spec-heading" className="flex flex-col gap-2.5">
        <h2 id="spec-heading" className="m-0 text-sm font-semibold text-muted-foreground">
          Spec
        </h2>
        <p className="m-0 font-medium">{spec.title}</p>
        {small !== undefined && (
          <p data-testid="small-order" className="m-0 text-xs text-muted-foreground">
            {small}
          </p>
        )}
        {summary !== "" && <Markdown source={summary} renderLink={webLink} compact className="leading-relaxed text-foreground/85" />}
        <a href={spec.url} target="_blank" rel="noreferrer" className="w-fit text-xs text-link">
          Spec #{spec.ticketId} on the tracker
        </a>
        <details open={order.phase === "SpecGate"} className="text-xs">
          <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">The full spec</summary>
          <div data-testid="spec-body" className="mt-2 max-h-[560px] overflow-auto rounded-lg border border-border-subtle bg-background p-4">
            <Markdown source={spec.body} renderLink={webLink} className="text-sm" />
          </div>
        </details>
      </section>
    </Card>
  );
}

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
        {mergeGate.checking && <p className="m-0 text-xs text-muted-foreground">Waiting for its Checks…</p>}
        <ChecksList checks={mergeGate.checks} />
      </section>
    </Card>
  );
}

/** How a repo's Gate state looks: merged done, open working, an abandoned one failed, the rest muted. */
const REPO_GATE_TONES: Readonly<Record<RepoGateRow["state"], Tone>> = {
  notDue: "muted",
  waiting: "muted",
  open: "working",
  merged: "done",
  unchanged: "muted",
};

/** A multi-repo Order's merge Gates side by side: each repo's Integration Branch, PR, Checks and Gate state. */
function RepoGatesCard({ gates }: { gates: readonly RepoGateRow[] }) {
  return (
    <Card className="px-[18px] py-4">
      <section aria-labelledby="repo-gates-heading" className="flex flex-col gap-2.5 [&_code]:font-mono [&_code]:text-xs">
        <h2 id="repo-gates-heading" className="m-0 text-sm font-semibold text-muted-foreground">
          Merge Gates
        </h2>
        <ul aria-label="Merge Gates" className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2">
          {gates.map((gate) => (
            <RepoGate key={gate.targetRepo} gate={gate} />
          ))}
        </ul>
      </section>
    </Card>
  );
}

function RepoGate({ gate }: { gate: RepoGateRow }) {
  const tone = TONE_CLASSES[gate.label === "Not merged" ? "failed" : REPO_GATE_TONES[gate.state]];
  const delivered = gate.pullRequest?.delivered;
  return (
    <li aria-label={gate.targetRepo} className="flex min-w-0 flex-col gap-2 rounded-[10px] border border-border-subtle p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-mono text-xs break-all">{gate.targetRepo}</span>
        <span data-testid="repo-gate-state" className={cn("rounded-full px-2 py-0.5 text-2xs font-medium", tone.text, tone.tint)}>
          {gate.label}
        </span>
      </div>
      <p data-testid="repo-gate-text" className="m-0 leading-relaxed">
        {gate.text}
      </p>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Integration Branch</dt>
        <dd className="m-0 min-w-0 break-all">{gate.integrationBranch ? <code>{gate.integrationBranch}</code> : "Not cut yet"}</dd>
        <dt className="text-muted-foreground">{delivered ? "Delivered branch" : "PR"}</dt>
        <dd className="m-0 min-w-0 break-all" data-testid="repo-gate-pr">
          {gate.pullRequest === undefined ? (
            "None yet"
          ) : delivered ? (
            <code>{delivered.branch}</code>
          ) : (
            <a href={gate.pullRequest.url} target="_blank" rel="noreferrer" className="text-link">
              {pullRequestName(gate.pullRequest)}
            </a>
          )}
        </dd>
      </dl>
      {gate.pullRequest !== undefined && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{gate.checking ? "Checks (running)" : "Checks"}</span>
          <ChecksList checks={gate.checks} />
        </div>
      )}
      {gate.afterMerge !== undefined && gate.afterMerge.checks.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Checks on main after its merge</span>
          <ChecksList checks={gate.afterMerge.checks} />
        </div>
      )}
    </li>
  );
}

/** The PR's Checks, each linked when the host gave a link; a failed one the factory ran itself shows why and its output. */
function ChecksList({ checks }: { checks: readonly Check[] }) {
  if (checks.length === 0) {
    return (
      <p data-testid="checks" className="m-0 text-xs text-muted-foreground">
        No Checks on this repo.
      </p>
    );
  }
  return (
    <ul aria-label="Checks" data-testid="checks" className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs">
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
          <span data-testid="check-state" className={cn("font-medium", TONE_CLASSES[GLANCE_TONES[check.state]].text)}>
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
          <ReplyBox
            orderId={order.id}
            placeholder={waiting.item ? "Answer the question…" : "Reply to the PM…"}
            proposed={waiting.item ? undefined : proposedRepoOf(order)}
          />
        )}
      </section>
    </Card>
  );
}

function MessageFrame({ author, meta, children }: { author: keyof typeof AUTHORS; meta: string; children: React.ReactNode }) {
  const who = AUTHORS[author];
  return (
    <li className="flex gap-3 border-b border-border-subtle/70 px-[18px] py-3.5 last:border-b-0">
      <span aria-hidden className={cn("flex size-[26px] shrink-0 items-center justify-center rounded-full text-2xs font-bold", who.avatar)}>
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
  const via = message.from && message.author === "Owner" ? ` · via ${ORIGIN_NAMES[message.from]}` : "";
  return (
    <MessageFrame author={message.author} meta={`${via} · ${whenText(message.at, now)}`}>
      {message.round && <strong className="font-semibold">Grilling round {message.round.number}</strong>}
      {message.text &&
        (message.author === "PM" ? (
          <Prose source={message.text} />
        ) : (
          <p className="m-0 leading-relaxed whitespace-pre-wrap text-foreground/90">{message.text}</p>
        ))}
      {message.round && <Questions questions={message.round.questions.map(({ number, question, recommendedAnswer }) => ({ number, question, recommendedAnswer }))} />}
      {message.round?.proposedRepo && <ProposedRepoLine proposed={message.round.proposedRepo} />}
    </MessageFrame>
  );
}

/** to-spec's seam check: the PM asks while it writes the spec. It waits in the Inbox too; the reply box answers it. */
function SeamCheckMessage({ item, now }: { item: SeamCheckItem; now: Date }) {
  return (
    <MessageFrame author="PM" meta={` · ${whenText(item.openedAt, now)}`}>
      <strong className="font-semibold">Seam check</strong>
      {item.preamble && <Prose source={item.preamble} />}
      <Questions questions={item.questions.map((question, index) => ({ number: index + 1, ...question }))} />
    </MessageFrame>
  );
}

function Questions({ questions }: { questions: readonly { number: number; question: string; recommendedAnswer?: string | undefined }[] }) {
  return (
    <div className="flex flex-col gap-2">
      {questions.map((question) => (
        <div key={question.number} className="flex gap-1.5">
          <strong className="leading-relaxed">{question.number}.</strong>{" "}
          <div className="min-w-0 flex-1">
            <Prose source={question.question} className="text-foreground" />
            {question.recommendedAnswer !== undefined && (
              <Prose source={`Recommended: ${question.recommendedAnswer}`} className="text-xs text-muted-foreground" />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/** A repo the PM proposes adding to the Order's Target Repos, and why. */
function ProposedRepoLine({ proposed }: { proposed: ProposedRepo }) {
  return (
    <p data-testid="proposed-repo" className="m-0 leading-relaxed text-foreground/90">
      <strong className="font-semibold">Proposed Target Repo:</strong> <span className="font-mono text-xs">{proposed.targetRepo}</span>
      {proposed.reason !== undefined && `: ${proposed.reason}`}
    </p>
  );
}

/** What the PM wrote: compact Markdown, its links only to the web, opening in a new tab. */
function Prose({ source, className }: { source: string; className?: string }) {
  return <Markdown source={source} renderLink={webLink} compact className={cn("leading-relaxed text-foreground/90", className)} />;
}

/**
 * Sends `Answer`: the grilling round's answers, or the Order's one open
 * Question or seam check. A round proposing a Target Repo needs the owner's
 * decision on it too.
 */
function ReplyBox({ orderId, placeholder, proposed }: { orderId: string; placeholder: string; proposed?: ProposedRepo | undefined }) {
  const [text, setText] = useState("");
  const [decision, setDecision] = useState<ProposedRepoDecision | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const hint = useId();
  const legend = useId();
  const undecided = proposed !== undefined && decision === undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // ↵ in an empty box sends nothing, as the disabled button doesn't.
    if (sending || text.trim() === "" || undecided) return;
    setSending(true);
    setError(null);
    const result = await sendCommand({ type: "Answer", orderId, text, ...(proposed && decision && { proposedRepo: decision }), from: "ui" });
    if (result.ok) {
      setText("");
      setDecision(undefined);
    } else setError(result.error);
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
          onKeyDown={submitOnEnter}
          rows={2}
          placeholder={placeholder}
          aria-describedby={hint}
          className="min-h-[34px] grow resize-y py-2 text-sm"
        />
        <Button type="submit" variant="secondary" size="sm" disabled={sending || text.trim() === "" || undecided}>
          Send answer
        </Button>
      </div>
      {proposed && (
        <fieldset aria-labelledby={legend} className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-0 p-0">
          <legend id={legend} className="mb-1 p-0 text-xs text-muted-foreground">
            The PM proposes adding {proposed.targetRepo} as a Target Repo.
          </legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`proposed-repo-${orderId}`} checked={decision === "accept"} onChange={() => setDecision("accept")} required />
            Add {proposed.targetRepo}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name={`proposed-repo-${orderId}`} checked={decision === "decline"} onChange={() => setDecision("decline")} required />
            Don&apos;t add it
          </label>
        </fieldset>
      )}
      <SendKeysHint id={hint} />
      {error && (
        <p role="alert" className="m-0 text-xs text-failed">
          {error}
        </p>
      )}
    </form>
  );
}

"use client";

import type { ScheduleChange, ScheduleRule, ScheduleSendTo, ScheduleView, Weekday } from "@software-factory/foreman";
import { scheduleLastResult, scheduleNextRun, scheduleWhen, WEEKDAYS } from "@software-factory/foreman/client";
import { CalendarClock, CircleAlert } from "lucide-react";
import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { Eyebrow } from "@/components/eyebrow";
import { Markdown, webLink } from "@/components/markdown";
import { SendKeysHint } from "@/components/send-keys-hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useForemanOrders } from "@/hooks/use-foreman";
import { submitOnEnter } from "@/lib/field-submit";
import { inboxItemHref } from "@/lib/inbox-href";
import { EMPTY_SCHEDULE_DRAFT, scheduleCommand, type ScheduleDraft } from "@/lib/schedule-draft";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";
import { TrackedValues } from "./assistant-tracked";

const REPEATS: readonly { readonly value: ScheduleRule["kind"]; readonly label: string }[] = [
  { value: "once", label: "Once" },
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Every weekday" },
  { value: "weekly", label: "Weekly, on some days" },
  { value: "monthly", label: "Monthly, on a date" },
];

/** Where a run goes besides the Assistant page, as the form offers it and a schedule shows it. */
const SEND_TO: readonly { readonly value: ScheduleSendTo | ""; readonly label: string; readonly shown?: string }[] = [
  { value: "", label: "Assistant page only" },
  { value: "slack", label: "Slack DM too", shown: "to your Slack DM" },
  { value: "telegram", label: "Telegram too", shown: "to Telegram" },
];

const DAY_LABELS: Readonly<Record<Weekday, string>> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

const STATUS_WORDS: Readonly<Record<ScheduleView["status"], string>> = {
  Waiting: "Waiting for approval",
  Active: "Active",
  Paused: "Paused",
  Finished: "Finished",
};

const SELECT_CLASSES =
  "h-[34px] w-full rounded-lg border border-border bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/**
 * The owner's schedules: each with when it runs, its next run and its last
 * result, to pause, resume or delete; and the form to add one, active at
 * once. A schedule typed in the chat (`schedule every monday 8:00 …`) shows
 * here too, waiting for approval in the Inbox.
 */
export function AssistantSchedules() {
  const { schedules, assistantTasks, inbox } = useForemanOrders();

  return (
    <section aria-labelledby="assistant-schedules-heading" className="flex min-w-0 flex-col gap-2">
      <Eyebrow id="assistant-schedules-heading">Schedules</Eyebrow>
      {schedules.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-border px-4 py-4 text-sm text-muted-foreground">
          No schedules yet. Add one below, or type <code className="font-mono text-xs">schedule every monday 8:00 …</code> in the chat or in
          Slack.
        </p>
      ) : (
        <ul aria-label="Schedules" className="m-0 flex list-none flex-col gap-2 p-0">
          {schedules.map((schedule) => (
            <ScheduleRow
              key={schedule.id}
              schedule={schedule}
              lastResult={scheduleLastResult(schedule, assistantTasks)}
              approvalId={inbox.find((item) => item.kind === "Schedule" && item.scheduleId === schedule.id)?.id}
            />
          ))}
        </ul>
      )}
      <NewScheduleForm />
    </section>
  );
}

function ScheduleRow({ schedule, lastResult, approvalId }: { schedule: ScheduleView; lastResult: string; approvalId: string | undefined }) {
  const [confirming, setConfirming] = useState(false);
  const name = `schedule #${schedule.number}`;
  const change = (verb: ScheduleChange) => sendCommand({ type: "ChangeSchedule", scheduleId: schedule.id, change: verb, from: "ui" });

  return (
    <li
      className={cn(
        "flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3 text-sm",
        schedule.status === "Waiting" && "border-needs-you/40",
      )}
    >
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarClock aria-hidden className="size-3.5 text-primary" />
        <strong className="font-semibold text-foreground">#{schedule.number}</strong>
        <span>· {STATUS_WORDS[schedule.status]}</span>
        {schedule.from === "slack" && <span>· from Slack</span>}
        {schedule.sendTo !== undefined && <span>· {SEND_TO.find((option) => option.value === schedule.sendTo)?.shown}</span>}
      </span>
      <p className="m-0 leading-relaxed whitespace-pre-wrap">{schedule.text}</p>
      <p className="m-0 text-xs text-muted-foreground">{scheduleWhen(schedule)}</p>
      <Markdown source={`${scheduleNextRun(schedule)} · ${lastResult}`} renderLink={webLink} compact className="text-xs text-muted-foreground" />
      <TrackedValues scheduleNumber={schedule.number} scheduleId={schedule.id} tracked={schedule.tracked} />
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {schedule.status === "Waiting" && (
          <Link href={approvalId ? inboxItemHref(approvalId) : "/inbox"} className="text-xs text-link underline underline-offset-2">
            Approve in the Inbox
          </Link>
        )}
        {schedule.status === "Active" && (
          <Button size="xs" variant="outline" aria-label={`Pause ${name}`} onClick={() => void change("pause")}>
            Pause
          </Button>
        )}
        {schedule.status === "Paused" && (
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

function NewScheduleForm() {
  const [draft, setDraft] = useState<ScheduleDraft>(EMPTY_SCHEDULE_DRAFT);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const edit = (change: Partial<ScheduleDraft>) => setDraft((current) => ({ ...current, ...change }));
  const hint = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    const result = await sendCommand(scheduleCommand(draft));
    if (result.ok) setDraft(EMPTY_SCHEDULE_DRAFT);
    else setError(result.error);
    setSending(false);
  }

  const toggleDay = (day: Weekday, on: boolean) =>
    edit({ days: on ? WEEKDAYS.filter((candidate) => candidate === day || draft.days.includes(candidate)) : draft.days.filter((d) => d !== day) });

  return (
    <form onSubmit={submit} aria-label="New schedule" className="flex flex-col gap-2.5 rounded-xl border border-border-subtle bg-card px-3.5 py-3">
      <Label>
        Task
        <Textarea
          value={draft.text}
          onChange={(e) => edit({ text: e.target.value })}
          onKeyDown={submitOnEnter}
          rows={2}
          placeholder="Summarise unread mail from my manager"
          aria-describedby={hint}
          className="resize-y text-sm"
        />
      </Label>
      <SendKeysHint id={hint} className="-mt-1.5" />
      <div className="grid grid-cols-2 gap-2">
        <Label>
          Repeat
          <select value={draft.repeat} onChange={(e) => edit({ repeat: e.target.value as ScheduleRule["kind"] })} className={SELECT_CLASSES}>
            {REPEATS.map((repeat) => (
              <option key={repeat.value} value={repeat.value}>
                {repeat.label}
              </option>
            ))}
          </select>
        </Label>
        <Label>
          Time
          <Input type="time" required value={draft.time} onChange={(e) => edit({ time: e.target.value })} />
        </Label>
      </div>
      {draft.repeat === "once" && (
        <Label>
          Date
          <Input type="date" required value={draft.date} onChange={(e) => edit({ date: e.target.value })} />
        </Label>
      )}
      {draft.repeat === "weekly" && (
        <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Days</legend>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {WEEKDAYS.map((day) => (
              <Label key={day} className="flex-row items-center gap-1 font-normal text-foreground">
                <input type="checkbox" checked={draft.days.includes(day)} onChange={(e) => toggleDay(day, e.target.checked)} />
                {DAY_LABELS[day]}
              </Label>
            ))}
          </div>
        </fieldset>
      )}
      {draft.repeat === "monthly" && (
        <Label>
          Day of the month
          <Input type="number" min={1} max={31} required value={draft.day} onChange={(e) => edit({ day: e.target.value })} />
        </Label>
      )}
      <Label>
        Send to
        <select value={draft.sendTo} onChange={(e) => edit({ sendTo: e.target.value as ScheduleSendTo | "" })} className={SELECT_CLASSES}>
          {SEND_TO.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </Label>
      <Label>
        Only if there&apos;s unread mail from
        <Input value={draft.skipFrom} onChange={(e) => edit({ skipFrom: e.target.value })} placeholder="optional, e.g. dana@example.com" />
      </Label>
      <Label>
        Only if there&apos;s unread mail matching
        <Input value={draft.skipMatching} onChange={(e) => edit({ skipMatching: e.target.value })} placeholder="optional, e.g. invoice" />
      </Label>
      <p className="m-0 text-xs text-muted-foreground">
        With either, a free check runs first, and the run is skipped at no Cost when there&apos;s nothing.
      </p>
      {error && (
        <p role="alert" className="m-0 flex items-center gap-1.5 text-sm text-failed">
          <CircleAlert aria-hidden className="size-4 shrink-0" />
          {error}
        </p>
      )}
      <Button type="submit" size="sm" disabled={sending} className="self-start">
        Add schedule
      </Button>
    </form>
  );
}

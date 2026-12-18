"use client";

import type { AssistantTaskView, SkillOfferView } from "@software-factory/foreman";
import { SAVE_AS_SKILL, SKILL_OFFER_BUTTONS, skillOfferLine } from "@software-factory/foreman/client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";

/**
 * Save as skill under an answer (spec #264): a Task drafts a Skill from the
 * request and the answer, which then waits for the owner in the Inbox. Not
 * under a Task still working, one that failed, or one that drafts a Skill.
 */
export function SaveAsSkill({ task, onDrafting }: { task: AssistantTaskView; onDrafting?: ((taskId: string) => void) | undefined }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (task.status !== "Done" || task.result === undefined || task.skillDraft !== undefined) return null;
  async function save() {
    setSending(true);
    const result = await sendCommand({ type: "SaveAsSkill", taskId: task.id, from: "ui" });
    setSending(false);
    setError(result.ok ? null : result.error);
    if (result.ok && "taskId" in result && typeof result.taskId === "string") onDrafting?.(result.taskId);
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="xs" variant="outline" disabled={sending} onClick={() => void save()}>
        {SAVE_AS_SKILL}
      </Button>
      {error && (
        <span role="alert" className="text-sm text-failed">
          {error}
        </span>
      )}
    </div>
  );
}

/** A Task's Skill offer: a schedule's Draft it / No, or Switch / Keep it once its Skill is added. Its words are the factory's. */
export function SkillOffer({ taskId, offer, onDrafting }: { taskId: string; offer: SkillOfferView; onDrafting?: ((taskId: string) => void) | undefined }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels = SKILL_OFFER_BUTTONS[offer.kind];
  async function decide(accept: boolean) {
    setSending(true);
    const result = await sendCommand({ type: "DecideSkillOffer", taskId, accept, from: "ui" });
    setSending(false);
    setError(result.ok ? null : result.error);
    // Draft it starts a drafting Task: the chat follows it there.
    if (result.ok && "taskId" in result && typeof result.taskId === "string") onDrafting?.(result.taskId);
  }
  return (
    <div
      role="group"
      aria-label={skillOfferLine(offer)}
      className={cn("flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-background px-3 py-2 text-sm", offer.status === "Waiting" && "border-needs-you/40")}
    >
      <span className="min-w-0 flex-1 break-words">{skillOfferLine(offer)}</span>
      {offer.status === "Waiting" && (
        <span className="flex items-center gap-2">
          <Button size="xs" disabled={sending} onClick={() => void decide(true)}>
            {labels.yes}
          </Button>
          <Button size="xs" variant="ghost" disabled={sending} onClick={() => void decide(false)}>
            {labels.no}
          </Button>
        </span>
      )}
      {error && (
        <span role="alert" className="w-full text-failed">
          {error}
        </span>
      )}
    </div>
  );
}

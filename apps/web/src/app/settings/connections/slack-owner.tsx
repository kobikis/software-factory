"use client";

import type { SlackConnectionDetails } from "@software-factory/foreman";
import { isSlackUserId } from "@software-factory/foreman/client";
import { CircleAlert } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showToast } from "@/lib/show-toast";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { Hint } from "./card-parts";
import { connectionRequest } from "./request";

const OWNER_PATH = "/api/connections/slack/owner";

/**
 * Slack's owner on the Slack card: the one Slack user the factory takes
 * Assistant requests and changes from (README "Slack"). Set from the owner's
 * Slack member ID, or by SLACK_OWNER_USER_ID in the env file, which wins;
 * while the env file sets Slack itself (`slackFromEnv`), only from there.
 * Without one, Slack refuses both.
 */
export function SlackOwner({ details, slackFromEnv }: { details: SlackConnectionDetails; slackFromEnv: boolean }) {
  const id = useId();
  const { owner, ownerFromEnv, ownerProblem } = details;
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState<"saving" | "clearing" | undefined>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = value.trim();
    if (!isSlackUserId(typed)) {
      setError("That isn't a Slack member ID. In Slack, open your profile, choose ⋯ More, then Copy member ID: it looks like U0123ABCD.");
      return;
    }
    setBusy("saving");
    setError(undefined);
    const answer = await connectionRequest("PUT", OWNER_PATH, { owner: typed });
    setBusy(undefined);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    setValue("");
    showToast({ kind: "success", title: "Slack owner saved", description: `Only ${typed} can ask the Assistant or change the factory from Slack.` });
  }

  async function clear() {
    setBusy("clearing");
    setError(undefined);
    const answer = await connectionRequest("DELETE", OWNER_PATH);
    setBusy(undefined);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    showToast({ kind: "success", title: "Slack owner cleared", description: "Slack takes Assistant requests and changes from no one now." });
  }

  return (
    <section aria-label="Slack owner" className="flex flex-col gap-2.5 border-t border-border-subtle pt-4">
      <h3 className="m-0 text-xs font-semibold">Owner</h3>
      {owner !== undefined ? (
        <Hint>
          Only <code className="font-mono">{owner}</code> can ask the Assistant or change the factory from Slack. Anyone else gets a neutral reply,
          nothing runs, and you get an Inbox item, at most one per person a day. Anyone in the factory channel can still ask for status and settings.
        </Hint>
      ) : (
        <p role="note" className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            No owner is set, so Slack refuses Assistant requests and changes from everyone, you included.{" "}
            {slackFromEnv ? "Set your Slack member ID in the env file." : "Set your Slack member ID."}
          </span>
        </p>
      )}
      {ownerProblem !== undefined && (
        <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
          {ownerProblem}
        </p>
      )}
      {ownerFromEnv ? (
        <Hint>
          Set by <code className="font-mono">SLACK_OWNER_USER_ID</code> in the env file, which wins over this page. Change it there and restart the factory.
        </Hint>
      ) : slackFromEnv ? (
        <Hint>
          The env file sets Slack, so its owner goes there too: <code className="font-mono">SLACK_OWNER_USER_ID</code>, your Slack member ID (in Slack, open your
          profile, choose ⋯ More, then Copy member ID). Then restart the factory.
        </Hint>
      ) : (
        <form onSubmit={save} aria-label="Set the Slack owner" className="flex max-w-[480px] flex-col gap-2.5">
          <Label>
            {owner === undefined ? "Your Slack member ID" : "Change to another Slack member ID"}
            <Input
              autoComplete="off"
              spellCheck={false}
              placeholder="U0123ABCD"
              value={value}
              aria-invalid={error !== undefined}
              aria-describedby={error !== undefined ? `${id}-error` : `${id}-hint`}
              onChange={(event) => {
                setValue(event.target.value);
                setError(undefined);
              }}
            />
            {error !== undefined ? (
              <span id={`${id}-error`} role="alert" className="text-xs font-normal leading-relaxed text-failed">
                {error}
              </span>
            ) : (
              <span id={`${id}-hint`} className="font-normal">
                In Slack, open your profile, choose ⋯ More, then Copy member ID.
              </span>
            )}
          </Label>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" size="sm" disabled={busy !== undefined || value.trim() === ""}>
              {busy === "saving" ? "Saving…" : "Save owner"}
            </Button>
            {owner !== undefined && (
              <Button type="button" variant="outline" size="sm" disabled={busy !== undefined} onClick={clear}>
                {busy === "clearing" ? "Clearing…" : "Clear owner"}
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

"use client";

import type { SlackConnectionDetails } from "@software-factory/foreman";
import { clockTime, isSlackUserId, NOT_A_SLACK_MEMBER_ID } from "@software-factory/foreman/client";
import { CircleAlert } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showToast } from "@/lib/show-toast";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { Hint } from "./card-parts";
import { connectionRequest } from "./request";

const OWNER_PATH = "/api/connections/slack/owner";
const CLAIM_PATH = "/api/connections/slack/owner/claim";

/** A claim this card started: its code (shown here only), when it expires, and the owner it would replace. */
interface ShownClaim {
  readonly code: string;
  readonly expiresAt: string;
  readonly replacing: string | undefined;
}

/** The owner as the card names them: their Slack name and member ID, or the ID alone. */
function ownerWords(owner: string, ownerName: string | undefined): string {
  return ownerName === undefined ? owner : `${ownerName} (${owner})`;
}

/**
 * Slack's owner on the Slack card: the one Slack user the factory takes
 * Assistant requests and changes from (README "Slack"). Claimed from Slack
 * (the card shows a one-time code to DM the bot) or set by member ID, even
 * while the env file sets Slack's tokens; SLACK_OWNER_USER_ID in the env
 * file wins over both. Without an owner, Slack refuses requests and changes.
 */
export function SlackOwner({ details }: { details: SlackConnectionDetails }) {
  const id = useId();
  const { owner, ownerName, ownerFromEnv, ownerProblem, claimRefusal, claimRefusedAt, claimEnded } = details;
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [claimError, setClaimError] = useState<string | undefined>();
  const [busy, setBusy] = useState<"saving" | "clearing" | "claiming" | undefined>();
  const [claim, setClaim] = useState<ShownClaim | undefined>();
  const [expired, setExpired] = useState(false);
  const [confirming, setConfirming] = useState(false);

  // The claim worked: the card's owner changed live, so the code is spent.
  useEffect(() => {
    if (claim === undefined || owner === undefined || owner === claim.replacing) return;
    setClaim(undefined);
    showToast({ kind: "success", title: "Slack owner claimed", description: `Only ${ownerWords(owner, ownerName)} can ask the Assistant or change the factory from Slack.` });
  }, [claim, owner, ownerName]);

  // The bot refused a claim in a way that ended it: the code is dead, so stop showing it (the card says why below).
  useEffect(() => {
    if (claimEnded && claimRefusedAt !== undefined) setClaim(undefined);
  }, [claimEnded, claimRefusedAt]);

  // The code stops working after its time: say so rather than show a dead code.
  useEffect(() => {
    if (claim === undefined) return;
    const timer = setTimeout(
      () => {
        setClaim(undefined);
        setExpired(true);
      },
      Math.max(0, Date.parse(claim.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [claim]);

  async function startClaim(replace: boolean) {
    setBusy("claiming");
    setClaimError(undefined);
    setExpired(false);
    const answer = await connectionRequest<{ code: string; expiresAt: string; confirm: boolean }>("POST", CLAIM_PATH, { replace });
    setBusy(undefined);
    if (!answer.ok) {
      if (answer.confirm) setConfirming(true);
      else setClaimError(answer.error);
      return;
    }
    setConfirming(false);
    if (answer.code !== undefined && answer.expiresAt !== undefined) setClaim({ code: answer.code, expiresAt: answer.expiresAt, replacing: owner });
  }

  async function cancelClaim() {
    setClaim(undefined);
    const answer = await connectionRequest("DELETE", CLAIM_PATH);
    if (!answer.ok) setClaimError(answer.error);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = value.trim();
    if (!isSlackUserId(typed)) {
      setError(NOT_A_SLACK_MEMBER_ID);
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
    setClaim(undefined);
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
    setClaim(undefined);
    showToast({ kind: "success", title: "Slack owner cleared", description: "Slack takes Assistant requests and changes from no one now." });
  }

  return (
    <section aria-label="Slack owner" className="flex flex-col gap-2.5 border-t border-border-subtle pt-4">
      <h3 className="m-0 text-xs font-semibold">Owner</h3>
      {owner !== undefined ? (
        <Hint>
          Only <strong className="font-medium text-foreground">{ownerWords(owner, ownerName)}</strong> can ask the Assistant or change the factory from
          Slack. Anyone else gets a neutral reply, nothing runs, and you get an Inbox item, at most one per person a day. Anyone in the factory channel
          can still ask for status and settings.
        </Hint>
      ) : (
        <p role="note" className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>No owner is set, so Slack refuses Assistant requests and changes from everyone, you included. Claim the factory from Slack, or set your Slack member ID.</span>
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
      ) : (
        <>
          <section aria-label="Claim from Slack" className="flex max-w-[480px] flex-col gap-2.5">
            {claim !== undefined ? (
              <div role="status" className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-muted/40 p-3">
                <p className="m-0 text-xs leading-relaxed">
                  In Slack, send the factory&apos;s bot this as a direct message. It works once, until {clockTime(claim.expiresAt)}.
                </p>
                <code aria-label="Message to send" className="w-fit rounded-md bg-card px-2.5 py-1.5 font-mono text-lg tracking-wider">
                  claim {claim.code}
                </code>
                <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                  Whoever sends it becomes the owner{claim.replacing !== undefined ? `, replacing ${ownerWords(claim.replacing, ownerName)}` : ""}. Keep it out of channels: there it stops working.
                </p>
                {claimRefusal !== undefined && (
                  <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
                    {claimRefusal}
                  </p>
                )}
                <div>
                  <Button type="button" variant="outline" size="sm" onClick={cancelClaim}>
                    Cancel claim
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {claimRefusal !== undefined && !expired && (
                  <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
                    {claimRefusal}
                  </p>
                )}
                {claimError !== undefined && (
                  <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
                    {claimError}
                  </p>
                )}
                {expired && (
                  <p role="status" className="m-0 text-xs leading-relaxed text-needs-you">
                    That code expired. Claim again for a new one.
                  </p>
                )}
                <Hint>Get a one-time code here, and DM it to the factory&apos;s bot in Slack: whoever sends it becomes the owner.</Hint>
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant={owner === undefined ? "default" : "outline"}
                    disabled={busy !== undefined}
                    onClick={() => (owner === undefined ? startClaim(false) : setConfirming(true))}
                  >
                    {busy === "claiming" ? "Starting…" : "Claim from Slack"}
                  </Button>
                </div>
              </>
            )}
          </section>
          <Dialog open={confirming} onOpenChange={setConfirming}>
            <DialogContent>
              <DialogTitle>Replace the current owner?</DialogTitle>
              <DialogDescription>
                {owner !== undefined ? ownerWords(owner, ownerName) : "Someone"} owns this factory now. Whoever DMs the bot the new code replaces them, and
                Slack stops taking requests from them.
              </DialogDescription>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    Keep the owner
                  </Button>
                </DialogClose>
                <Button type="button" disabled={busy !== undefined} onClick={() => startClaim(true)}>
                  Start a claim
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <form onSubmit={save} aria-label="Set the Slack owner" className="flex max-w-[480px] flex-col gap-2.5">
            <Label>
              {owner === undefined ? "Or type your Slack member ID" : "Change to another Slack member ID"}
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
              <Button type="submit" size="sm" variant="outline" disabled={busy !== undefined || value.trim() === ""}>
                {busy === "saving" ? "Saving…" : "Save owner"}
              </Button>
              {owner !== undefined && (
                <Button type="button" variant="outline" size="sm" disabled={busy !== undefined} onClick={clear}>
                  {busy === "clearing" ? "Clearing…" : "Clear owner"}
                </Button>
              )}
            </div>
          </form>
        </>
      )}
    </section>
  );
}

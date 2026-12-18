"use client";

import type { ConnectionView } from "@software-factory/foreman";
import { SLACK_APPS_URL, slackAppSettingsUrl, slackManifestJson, slackNewAppUrl, slackReinstallHint } from "@software-factory/foreman/client";
import { CircleAlert, Copy, ExternalLink } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showToast } from "@/lib/show-toast";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { Hint, Step } from "./card-parts";
import { ConnectionCard } from "./connection-card";
import { connectionRequest } from "./request";
import { SlackOwner } from "./slack-owner";

interface SlackChannel {
  readonly id: string;
  readonly name: string;
  readonly private: boolean;
}

/** What the server's Slack routes answer (apps/web/src/server/slack-connector.ts). */
interface SlackAnswer {
  readonly ok: boolean;
  readonly workspace?: string;
  readonly bot?: string;
  readonly appId?: string;
  readonly channels?: readonly SlackChannel[];
  readonly channelsProblem?: string;
  readonly installUrl?: string;
  /** On a refusal, what's wrong with each field (`bot` is then the bot token's problem, not the bot's name). */
  readonly app?: string;
  readonly channel?: string;
  readonly error?: string;
}

async function call(method: "POST" | "DELETE", path: string, body?: unknown): Promise<SlackAnswer> {
  return (await connectionRequest<Omit<SlackAnswer, "ok">>(method, path, body)) as SlackAnswer;
}

/**
 * The Slack card: connect from the page (create the app, paste and check its
 * tokens, pick the channel), disconnect, and reinstall the app when it lacks
 * scopes the factory's manifest gained later (files:read among them: the
 * card then needs attention). From the env file there's
 * nothing to disconnect here: the card says to change the env file. Its
 * Owner section works either way (unless SLACK_OWNER_USER_ID is set).
 */
export function SlackCard({ connection }: { connection: ConnectionView }) {
  const state = connection.state;
  const reinstall = slackReinstallHint(connection);
  return (
    <ConnectionCard connection={connection} controls={state === "connected" || state === "needs-attention" ? <DisconnectSlack /> : undefined}>
      {reinstall !== undefined && (
        <p role="note" aria-label="Slack app scopes" className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            {reinstall.text}{" "}
            <a href={reinstall.installUrl} target="_blank" rel="noreferrer" className="font-medium text-link underline">
              Reinstall the app
            </a>
          </span>
        </p>
      )}
      {connection.name === "slack" && <SlackOwner details={connection.details} />}
      {state === "not-connected" && <ConnectSlack />}
      {/* An app lacking files:read needs a reinstall, not new tokens: its note above links to it. */}
      {state === "needs-attention" && (reinstall === undefined || connection.problem !== undefined) && <ConnectSlack again />}
    </ConnectionCard>
  );
}

/** Disconnect, after the owner confirms: stops the Slack Surface and deletes the stored tokens. */
function DisconnectSlack() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);

  async function disconnect() {
    setSending(true);
    setError(undefined);
    const answer = await call("DELETE", "/api/connections/slack");
    setSending(false);
    if (!answer.ok) {
      setError(answer.error ?? "Slack didn't disconnect.");
      return;
    }
    setOpen(false);
    showToast({ kind: "success", title: "Slack disconnected", description: "Its tokens are deleted." });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          Disconnect
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Disconnect Slack?</DialogTitle>
        <DialogDescription>
          The factory stops listening and posting in Slack, and deletes the bot and app tokens it stored. The Slack app itself stays as
          it is.
        </DialogDescription>
        {error !== undefined && (
          <p role="alert" className="m-0 text-sm text-failed">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" disabled={sending} onClick={disconnect}>
            Disconnect Slack
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FieldProblem({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} className="text-xs font-normal leading-relaxed text-failed">
      {children}
    </span>
  );
}

function ExternalButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={href} target="_blank" rel="noreferrer">
        {children}
        <ExternalLink aria-hidden className="size-3.5" />
      </a>
    </Button>
  );
}

/** The steps to connect Slack: create the app, paste its tokens and check them with Slack, choose the channel, connect. */
function ConnectSlack({ again = false }: { again?: boolean }) {
  const id = useId();
  const [botToken, setBotToken] = useState("");
  const [appToken, setAppToken] = useState("");
  const [checked, setChecked] = useState<SlackAnswer | undefined>();
  const [problems, setProblems] = useState<SlackAnswer | undefined>();
  const [channel, setChannel] = useState<string | undefined>();
  const [busy, setBusy] = useState<"checking" | "connecting" | undefined>();

  /** Changing a token makes the last check stale. */
  function changeToken(set: (value: string) => void, value: string) {
    set(value);
    setChecked(undefined);
    setProblems(undefined);
    setChannel(undefined);
  }

  async function check(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setBusy("checking");
    setProblems(undefined);
    const answer = await call("POST", "/api/connections/slack/check", { botToken, appToken });
    setBusy(undefined);
    if (!answer.ok) {
      setChecked(undefined);
      setProblems(answer);
      return;
    }
    setChecked(answer);
    setChannel((current) => (answer.channels?.some((candidate) => candidate.id === current) ? current : answer.channels?.[0]?.id));
  }

  async function connect() {
    if (channel === undefined) return;
    setBusy("connecting");
    setProblems(undefined);
    const answer = await call("POST", "/api/connections/slack", { botToken, appToken, channel });
    setBusy(undefined);
    if (!answer.ok) {
      setProblems(answer);
      if (answer.bot !== undefined || answer.app !== undefined) setChecked(undefined);
      return;
    }
    setBotToken("");
    setAppToken("");
    setChecked(undefined);
    showToast({ kind: "success", title: "Slack connected", description: "The factory is listening in Slack now." });
  }

  async function copyManifest() {
    try {
      await navigator.clipboard.writeText(slackManifestJson());
      showToast({ kind: "success", title: "Manifest copied", description: "Paste it into Slack's “From a manifest” box." });
    } catch {
      showToast({ kind: "error", title: "Couldn't copy the manifest", description: "Your browser refused. Use Create the Slack app instead." });
    }
  }

  const botProblem = problems?.bot;
  const appProblem = problems?.app;
  const settingsUrl = slackAppSettingsUrl(checked?.appId);

  return (
    <section aria-label={again ? "Connect Slack again" : "Connect Slack"} className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      {again && <Hint>Paste the app&apos;s tokens again to replace the stored ones.</Hint>}
      <ol className="m-0 flex list-none flex-col gap-5 p-0">
        <Step number={1} title="Create the Slack app">
          <Hint>
            Create the factory&apos;s app from its manifest (Socket Mode, so no public address), install it to your workspace, then under
            Basic Information → App-Level Tokens make a token with <code className="font-mono">connections:write</code>.
          </Hint>
          <div className="flex flex-wrap items-center gap-2.5">
            <ExternalButton href={slackNewAppUrl()}>Create the Slack app</ExternalButton>
            <Button type="button" variant="outline" size="sm" onClick={copyManifest}>
              <Copy aria-hidden className="size-3.5" />
              Copy manifest
            </Button>
            <a href={SLACK_APPS_URL} target="_blank" rel="noreferrer" className="text-xs text-link hover:underline">
              Your Slack apps
            </a>
          </div>
        </Step>

        <Step number={2} title="Paste its tokens">
          <form onSubmit={check} aria-label="Slack tokens" className="flex max-w-[480px] flex-col gap-3">
            <Label>
              Bot token
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="xoxb-…"
                value={botToken}
                aria-invalid={botProblem !== undefined}
                aria-describedby={botProblem !== undefined ? `${id}-bot` : `${id}-bot-hint`}
                onChange={(event) => changeToken(setBotToken, event.target.value)}
              />
              {botProblem !== undefined ? (
                <FieldProblem id={`${id}-bot`}>{botProblem}</FieldProblem>
              ) : (
                <span id={`${id}-bot-hint`} className="font-normal">
                  OAuth &amp; Permissions → Bot User OAuth Token
                </span>
              )}
            </Label>
            <Label>
              App token
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="xapp-…"
                value={appToken}
                aria-invalid={appProblem !== undefined}
                aria-describedby={appProblem !== undefined ? `${id}-app` : `${id}-app-hint`}
                onChange={(event) => changeToken(setAppToken, event.target.value)}
              />
              {appProblem !== undefined ? (
                <FieldProblem id={`${id}-app`}>{appProblem}</FieldProblem>
              ) : (
                <span id={`${id}-app-hint`} className="font-normal">
                  Basic Information → App-Level Tokens
                </span>
              )}
            </Label>
            <div>
              <Button type="submit" variant="outline" size="sm" disabled={busy !== undefined || botToken === "" || appToken === ""}>
                {busy === "checking" ? "Checking…" : "Check tokens"}
              </Button>
            </div>
            <Hint>The factory asks Slack whose tokens these are before it saves anything. Saved tokens go into the Keychain and never show again.</Hint>
          </form>
        </Step>

        {checked?.ok && (
          <Step number={3} title="Choose the factory channel">
            <p role="status" className="m-0 text-xs">
              Slack says these are <strong>@{checked.bot}</strong>&apos;s tokens in <strong>{checked.workspace}</strong>.
            </p>
            <ChannelChoice answer={checked} channel={channel} onChoose={setChannel} onRefresh={() => check()} refreshing={busy === "checking"} />
            {problems?.channel !== undefined && (
              <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
                {problems.channel}
                {problems.installUrl !== undefined && (
                  <>
                    {" "}
                    <a href={problems.installUrl} target="_blank" rel="noreferrer" className="font-medium text-link underline">
                      Reinstall the app
                    </a>
                  </>
                )}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2.5">
              <Button type="button" size="sm" disabled={busy !== undefined || channel === undefined} onClick={connect}>
                {busy === "connecting" ? "Connecting…" : "Connect Slack"}
              </Button>
              <a href={settingsUrl} target="_blank" rel="noreferrer" className="text-xs text-link hover:underline">
                The app&apos;s settings
              </a>
            </div>
          </Step>
        )}
      </ol>
      {problems?.error !== undefined && (
        <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
          {problems.error}
        </p>
      )}
    </section>
  );
}

/** The channels the bot is in, or why there are none: not invited anywhere yet, or the app lacks the scopes to list them. */
function ChannelChoice({
  answer,
  channel,
  onChoose,
  onRefresh,
  refreshing,
}: {
  answer: SlackAnswer;
  channel: string | undefined;
  onChoose: (id: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const refresh = (
    <div>
      <Button type="button" variant="outline" size="sm" disabled={refreshing} onClick={onRefresh}>
        {refreshing ? "Checking…" : "Check again"}
      </Button>
    </div>
  );
  if (answer.channels === undefined) {
    return (
      <>
        <p role="alert" className="m-0 text-xs leading-relaxed text-needs-you">
          {answer.channelsProblem}
          {answer.installUrl !== undefined && (
            <>
              {" "}
              <a href={answer.installUrl} target="_blank" rel="noreferrer" className="font-medium text-link underline">
                Reinstall the app
              </a>
            </>
          )}
        </p>
        {refresh}
      </>
    );
  }
  if (answer.channels.length === 0) {
    return (
      <>
        <Hint>
          @{answer.bot} isn&apos;t in any channel yet. In Slack, open the channel the factory should post in and type{" "}
          <code className="font-mono">/invite @{answer.bot}</code>, then check again.
        </Hint>
        {refresh}
      </>
    );
  }
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-xs font-medium text-muted-foreground">Factory channel</legend>
      {answer.channels.map((candidate) => (
        <label key={candidate.id} className="flex items-center gap-2 text-sm">
          <input type="radio" name="slack-channel" value={candidate.id} checked={channel === candidate.id} onChange={() => onChoose(candidate.id)} />
          <span>#{candidate.name}</span>
          {candidate.private && <span className="text-xs text-muted-foreground">private</span>}
        </label>
      ))}
      <Hint>
        Only channels @{answer.bot} is in. For another, type <code className="font-mono">/invite @{answer.bot}</code> in it, then{" "}
        <button type="button" onClick={onRefresh} className="cursor-pointer border-0 bg-transparent p-0 text-xs text-link underline">
          check again
        </button>
        .
      </Hint>
    </fieldset>
  );
}

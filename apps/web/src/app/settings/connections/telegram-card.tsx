"use client";

import type { ConnectionView } from "@software-factory/foreman";
import {
  TELEGRAM_BOT_GUIDE_URL,
  TELEGRAM_BOTFATHER_URL,
  TELEGRAM_PAIRING_MINUTES,
  TELEGRAM_PRIVACY_NOTE,
  clockTime,
  telegramPairCommand,
} from "@software-factory/foreman/client";
import { Copy, ExternalLink, ShieldAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showToast } from "@/lib/show-toast";
import { Hint, Step } from "./card-parts";
import { ConnectionCard } from "./connection-card";
import { connectionRequest, type ConnectionReply } from "./request";

/** What the server's Telegram routes answer, besides `ok` and `error` (apps/web/src/server/telegram-connector.ts). */
interface TelegramFields {
  /** On a check: the bot's username and name. */
  readonly bot: string;
  readonly name: string;
  /** On a refusal: what's wrong with the token. */
  readonly tokenProblem: string;
  /** On a pairing: the one-time code and when it stops working. */
  readonly code: string;
  readonly expiresAt: string;
}

type TelegramAnswer = ConnectionReply<TelegramFields>;

/**
 * The Telegram card: says plainly that Telegram bot chats aren't end-to-end
 * encrypted, then connects a bot made with @BotFather (paste its token,
 * check it with Telegram, connect), pairs the owner with a one-time code, and
 * disconnects. From the env file only pairing is done here.
 */
export function TelegramCard({ connection }: { connection: ConnectionView }) {
  const state = connection.state;
  const details = connection.name === "telegram" ? connection.details : {};
  const running = (state === "connected" || state === "from-env") && details.bot !== undefined && connection.problem === undefined;
  return (
    <ConnectionCard connection={connection} controls={state === "connected" || state === "needs-attention" ? <DisconnectTelegram /> : undefined}>
      <p role="note" aria-label="Telegram privacy" className="m-0 flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-xs leading-relaxed">
        <ShieldAlert aria-hidden className="mt-px size-3.5 shrink-0" />
        <span>{TELEGRAM_PRIVACY_NOTE}</span>
      </p>
      {running && <PairTelegram bot={details.bot!} owner={details.owner} />}
      {state === "not-connected" && <ConnectTelegram />}
      {state === "needs-attention" && <ConnectTelegram again />}
    </ConnectionCard>
  );
}

function ExternalLinkButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={href} target="_blank" rel="noreferrer">
        {children}
        <ExternalLink aria-hidden className="size-3.5" />
      </a>
    </Button>
  );
}

/** The steps to connect Telegram: make a bot with @BotFather, paste and check its token, connect. */
function ConnectTelegram({ again = false }: { again?: boolean }) {
  const id = useId();
  const [token, setToken] = useState("");
  const [checked, setChecked] = useState<Extract<TelegramAnswer, { ok: true }> | undefined>();
  const [problems, setProblems] = useState<Extract<TelegramAnswer, { ok: false }> | undefined>();
  const [busy, setBusy] = useState<"checking" | "connecting" | undefined>();

  function changeToken(value: string) {
    setToken(value);
    setChecked(undefined);
    setProblems(undefined);
  }

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("checking");
    setProblems(undefined);
    const answer = await connectionRequest<TelegramFields>("POST", "/api/connections/telegram/check", { token });
    setBusy(undefined);
    if (!answer.ok) {
      setChecked(undefined);
      setProblems(answer);
      return;
    }
    setChecked(answer);
  }

  async function connect() {
    setBusy("connecting");
    setProblems(undefined);
    const answer = await connectionRequest<TelegramFields>("POST", "/api/connections/telegram", { token });
    setBusy(undefined);
    if (!answer.ok) {
      setProblems(answer);
      if (answer.tokenProblem !== undefined) setChecked(undefined);
      return;
    }
    setToken("");
    setChecked(undefined);
    showToast({ kind: "success", title: "Telegram connected", description: "Now pair your Telegram account with the bot." });
  }

  const tokenProblem = problems?.tokenProblem;
  return (
    <section aria-label={again ? "Connect Telegram again" : "Connect Telegram"} className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      {again && <Hint>Paste the bot&apos;s token again to replace the stored one.</Hint>}
      <ol className="m-0 flex list-none flex-col gap-5 p-0">
        <Step number={1} title="Make a bot with @BotFather">
          <Hint>
            In Telegram, open @BotFather and send <code className="font-mono">/newbot</code>. Give the bot a name and a username, and copy the
            token it gives you. The factory polls Telegram for messages, so it needs no public address.
          </Hint>
          <div className="flex flex-wrap items-center gap-2.5">
            <ExternalLinkButton href={TELEGRAM_BOTFATHER_URL}>Open @BotFather</ExternalLinkButton>
            <a href={TELEGRAM_BOT_GUIDE_URL} target="_blank" rel="noreferrer" className="text-xs text-link hover:underline">
              Telegram&apos;s guide to @BotFather
            </a>
          </div>
        </Step>

        <Step number={2} title="Paste its token">
          <form onSubmit={check} aria-label="Telegram's token" className="flex max-w-[480px] flex-col gap-3">
            <Label>
              Bot token
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="123456789:AA…"
                value={token}
                aria-invalid={tokenProblem !== undefined}
                aria-describedby={tokenProblem !== undefined ? `${id}-token` : `${id}-token-hint`}
                onChange={(event) => changeToken(event.target.value)}
              />
              {tokenProblem !== undefined ? (
                <span id={`${id}-token`} className="text-xs font-normal leading-relaxed text-failed">
                  {tokenProblem}
                </span>
              ) : (
                <span id={`${id}-token-hint`} className="font-normal">
                  The token @BotFather gave you
                </span>
              )}
            </Label>
            <div>
              <Button type="submit" variant="outline" size="sm" disabled={busy !== undefined || token === ""}>
                {busy === "checking" ? "Checking…" : "Check token"}
              </Button>
            </div>
            <Hint>The factory asks Telegram whose token this is before it saves anything. A saved token goes into the Keychain and never shows again.</Hint>
          </form>
        </Step>

        {checked?.ok && (
          <Step number={3} title="Connect">
            <p role="status" className="m-0 text-xs">
              Telegram says this is <strong>@{checked.bot}</strong> ({checked.name}).
            </p>
            <div>
              <Button type="button" size="sm" disabled={busy !== undefined} onClick={connect}>
                {busy === "connecting" ? "Connecting…" : "Connect Telegram"}
              </Button>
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

/**
 * Pairing: a one-time code the owner sends the bot as `/pair <code>`. Who
 * sends it becomes the only person the bot takes requests from. A new code
 * replaces the old one, so the owner can pair another account.
 */
function PairTelegram({ bot, owner }: { bot: string; owner: string | undefined }) {
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string; owner: string | undefined } | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const shownFor = useRef(owner);

  // The owner sent the code: it's used up, so it goes.
  useEffect(() => {
    if (owner === shownFor.current) return;
    shownFor.current = owner;
    if (pairing !== undefined && owner !== undefined) {
      setPairing(undefined);
      showToast({ kind: "success", title: "Telegram paired", description: `The bot takes requests from Telegram user ${owner} only.` });
    }
  }, [owner, pairing]);

  async function makeCode() {
    setBusy(true);
    setError(undefined);
    const answer = await connectionRequest<TelegramFields>("POST", "/api/connections/telegram/pairing", {});
    setBusy(false);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    if (answer.code === undefined || answer.expiresAt === undefined) {
      setError("The factory didn't make a code.");
      return;
    }
    setPairing({ code: answer.code, expiresAt: answer.expiresAt, owner });
  }

  async function copy(command: string) {
    try {
      await navigator.clipboard.writeText(command);
      showToast({ kind: "success", title: "Copied", description: `Send it to @${bot} in Telegram.` });
    } catch {
      showToast({ kind: "error", title: "Couldn't copy", description: "Your browser refused. Type it instead." });
    }
  }

  const command = pairing === undefined ? undefined : telegramPairCommand(pairing.code);
  return (
    <section aria-label="Pair your Telegram account" className="flex flex-col gap-2.5 border-t border-border-subtle pt-4">
      <h3 className="m-0 text-xs font-semibold">{owner === undefined ? "Pair your Telegram account" : "Paired"}</h3>
      <Hint>
        {owner === undefined
          ? `The bot takes requests from no one until you pair: make a code, then send it to @${bot} from your own Telegram account. It works once, for ${TELEGRAM_PAIRING_MINUTES} minutes.`
          : `The bot takes requests from Telegram user ${owner} only; anyone else is refused and shows up in your Inbox. To use another account, make a new code and send it from there.`}
      </Hint>
      {command !== undefined && pairing !== undefined && (
        <div role="status" aria-label="Pairing code" className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3">
          <p className="m-0 text-xs">
            Send this to <strong>@{bot}</strong> before {clockTime(pairing.expiresAt)}:
          </p>
          <code className="w-fit rounded-md bg-muted px-2 py-1 font-mono text-sm">{command}</code>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="button" variant="outline" size="sm" onClick={() => copy(command)}>
              <Copy aria-hidden className="size-3.5" />
              Copy
            </Button>
            <ExternalLinkButton href={`https://t.me/${bot}`}>Open @{bot} in Telegram</ExternalLinkButton>
          </div>
        </div>
      )}
      {error !== undefined && (
        <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
          {error}
        </p>
      )}
      <div>
        <Button type="button" variant={owner === undefined && pairing === undefined ? "default" : "outline"} size="sm" disabled={busy} onClick={makeCode}>
          {pairing !== undefined ? "Make a new code" : owner === undefined ? "Make a pairing code" : "Pair another account"}
        </Button>
      </div>
    </section>
  );
}

/** Disconnect, after the owner confirms: stops long polling, deletes the token and forgets the owner. */
function DisconnectTelegram() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);

  async function disconnect() {
    setSending(true);
    setError(undefined);
    const answer = await connectionRequest<TelegramFields>("DELETE", "/api/connections/telegram");
    setSending(false);
    if (!answer.ok) {
      setError(answer.error ?? "Telegram didn't disconnect.");
      return;
    }
    setOpen(false);
    showToast({ kind: "success", title: "Telegram disconnected", description: "Its token is deleted and the owner forgotten." });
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
        <DialogTitle>Disconnect Telegram?</DialogTitle>
        <DialogDescription>
          The factory stops polling Telegram, deletes the bot token it stored and forgets who the owner is. The bot itself stays in
          @BotFather.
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
            Disconnect Telegram
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

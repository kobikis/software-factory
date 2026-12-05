"use client";

import type { ConnectionView, GoogleConnectOutcome } from "@software-factory/foreman";
import {
  GOOGLE_ASSISTANT_PERMISSIONS,
  GOOGLE_SETUP_LINKS,
  googleConnectMessage,
  googleTestingWarning,
  isGoogleConnectOutcome,
} from "@software-factory/foreman/client";
import { CircleAlert, ExternalLink } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { showToast } from "@/lib/show-toast";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { ConnectionCard } from "./connection-card";

type GoogleView = Extract<ConnectionView, { name: "google-assistant" }>;

const ENDPOINT = "/api/connections/google";

/** What the server said: `{ok, message}` (or `{ok, url}` from start), or `{ok: false, error}`. */
type Reply = { ok: true; message?: string; url?: string } | { ok: false; error: string };

async function send(method: "PUT" | "POST" | "DELETE", path: string, body?: unknown): Promise<Reply> {
  try {
    const response = await fetch(path, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return (await response.json()) as Reply;
  } catch {
    return { ok: false, error: "The factory didn't answer. Is it still running?" };
  }
}

/** What came back from Google, from the page's `?google=` (set by the callback), once: the URL is tidied afterwards. */
function useConnectOutcome(): { outcome: GoogleConnectOutcome; extra: string[] } | undefined {
  const [outcome, setOutcome] = useState<{ outcome: GoogleConnectOutcome; extra: string[] } | undefined>();
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const word = params.get("google");
    if (!isGoogleConnectOutcome(word)) return;
    // Only scope-like words: the URL is the callback's, but anyone can link to this page.
    const extra = (params.get("extra") ?? "").split(" ").filter((scope) => /^[\w.-]{1,60}$/.test(scope)).slice(0, 5);
    setOutcome({ outcome: word, extra });
    params.delete("google");
    params.delete("extra");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest === "" ? "" : `?${rest}`}`);
  }, []);
  return outcome;
}

/**
 * Google for the Assistant's card: the one-time client setup, Connect Google
 * (off to Google's consent screen and back), the account and read-only
 * permissions once connected, the Testing warning, Reconnect when Google
 * refused the grant, and Disconnect.
 */
export function GoogleCard({ connection }: { connection: GoogleView }) {
  const outcome = useConnectOutcome();
  const { state, details } = connection;
  const clientSaved = details.client === true;
  const warning = googleTestingWarning(connection);
  const tokenKept = state === "connected" || state === "needs-attention";
  return (
    <ConnectionCard
      connection={connection}
      controls={
        state === "from-env" ? (
          <Button type="button" variant="outline" size="sm">
            Disconnect
          </Button>
        ) : tokenKept ? (
          <>
            {state === "needs-attention" && <ConnectButton label="Reconnect" />}
            <DisconnectGoogle />
          </>
        ) : undefined
      }
    >
      {outcome !== undefined && <OutcomeNote outcome={outcome.outcome} extra={outcome.extra} />}
      {warning !== undefined && (
        <p role="note" aria-label="Testing grant" className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          {warning}
        </p>
      )}
      {state === "not-connected" && (clientSaved ? <ReadyToConnect testing={details.testing === true} /> : <ClientSetup />)}
      {tokenKept && <TestingChoice testing={details.testing === true} />}
    </ConnectionCard>
  );
}

function OutcomeNote({ outcome, extra }: { outcome: GoogleConnectOutcome; extra: string[] }) {
  const ok = outcome === "connected";
  return (
    <p role={ok ? "status" : "alert"} aria-label="Connect Google" className={cn("m-0 text-xs leading-relaxed", ok ? "text-done" : "text-failed")}>
      {googleConnectMessage(outcome, outcome === "extra-scope" ? extra : [])}
    </p>
  );
}

/** Off to Google's consent screen: the server makes a fresh attempt and says where to go. */
function ConnectButton({ label }: { label: string }) {
  const [busy, setBusy] = useState(false);
  async function connect() {
    setBusy(true);
    const reply = await send("POST", `${ENDPOINT}/start`, {});
    if (reply.ok && reply.url !== undefined) {
      window.location.assign(reply.url);
      return;
    }
    setBusy(false);
    showToast({ kind: "error", title: "Couldn't start connecting Google", description: reply.ok ? "The factory gave no address." : reply.error });
  }
  return (
    <Button type="button" size="sm" disabled={busy} onClick={connect}>
      {busy ? "Opening Google…" : label}
    </Button>
  );
}

function Hint({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} className="m-0 text-xs leading-relaxed text-muted-foreground">
      {children}
    </p>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-semibold">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h3 className="m-0 text-xs font-semibold">{title}</h3>
        {children}
      </div>
    </li>
  );
}

function GoogleLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex w-fit items-center gap-1 text-xs text-link hover:underline">
      {children}
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

/** What the Assistant gets, as Google's consent screen will ask. */
function Permissions() {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">It asks Google only for</span>
      <ul aria-label="Permissions it asks for" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {GOOGLE_ASSISTANT_PERMISSIONS.map((permission) => (
          <li key={permission} className="rounded-full bg-muted px-2.5 py-0.5 text-xs">
            {permission}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The one-time setup of the owner's own Desktop app client in Google Cloud, then its ID and secret. */
function ClientSetup() {
  return (
    <section aria-label="Set up your Google client" className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      <Hint>
        The Assistant uses a Google client of your own, so its access is yours alone and shares nothing with the factory&apos;s Google sign-in.
        It takes a few minutes, once.
      </Hint>
      <ol className="m-0 flex list-none flex-col gap-4 p-0">
        <Step number={1} title="Create a Google Cloud project">
          <GoogleLink href={GOOGLE_SETUP_LINKS.newProject}>New project</GoogleLink>
        </Step>
        <Step number={2} title="Turn on the Gmail, Calendar and Drive APIs">
          <GoogleLink href={GOOGLE_SETUP_LINKS.enableApis}>Enable the three APIs</GoogleLink>
        </Step>
        <Step number={3} title="Set up the consent screen">
          <Hint>Choose External, fill in the app name and your address, then under Audience add yourself as a test user.</Hint>
          <div className="flex flex-wrap gap-3">
            <GoogleLink href={GOOGLE_SETUP_LINKS.consentScreen}>Consent screen</GoogleLink>
            <GoogleLink href={GOOGLE_SETUP_LINKS.audience}>Audience and test users</GoogleLink>
          </div>
        </Step>
        <Step number={4} title="Create a Desktop app client">
          <Hint>Under Clients, create a client of type Desktop app. Google then shows its client ID and secret.</Hint>
          <GoogleLink href={GOOGLE_SETUP_LINKS.newClient}>New client</GoogleLink>
        </Step>
        <Step number={5} title="Paste its ID and secret">
          <ClientForm />
        </Step>
      </ol>
    </section>
  );
}

function ClientForm({ onSaved }: { onSaved?: () => void }) {
  const id = useId();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [testing, setTesting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    const reply = await send("PUT", `${ENDPOINT}/client`, { clientId, clientSecret, testing });
    setBusy(false);
    if (!reply.ok) {
      setError(reply.error);
      return;
    }
    setClientId("");
    setClientSecret("");
    showToast({ kind: "success", title: reply.message ?? "Saved your Google client." });
    onSaved?.();
  }

  return (
    <form onSubmit={save} aria-label="Google client" className="flex max-w-[480px] flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-id`} className="text-xs font-medium text-muted-foreground">
          Client ID
        </label>
        <Input
          id={`${id}-id`}
          autoComplete="off"
          spellCheck={false}
          placeholder="…apps.googleusercontent.com"
          value={clientId}
          onChange={(event) => setClientId(event.target.value)}
          className="font-mono"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-secret`} className="text-xs font-medium text-muted-foreground">
          Client secret
        </label>
        <Input
          id={`${id}-secret`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={clientSecret}
          onChange={(event) => setClientSecret(event.target.value)}
          aria-describedby={`${id}-secret-help`}
          className="font-mono"
        />
        <Hint id={`${id}-secret-help`}>It goes into the Keychain and is never shown again.</Hint>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={testing} onChange={(event) => setTesting(event.target.checked)} className="mt-1" aria-describedby={`${id}-testing-help`} />
        <span className="flex flex-col gap-0.5">
          My consent screen is in Testing
          <span id={`${id}-testing-help`} className="text-xs text-muted-foreground">
            Google ends a Testing app&apos;s grants after 7 days; the card then warns you before it does.
          </span>
        </span>
      </label>
      {error !== undefined && (
        <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" variant="outline" size="sm" disabled={busy || clientId.trim() === "" || clientSecret.trim() === ""}>
          {busy ? "Saving…" : "Save client"}
        </Button>
      </div>
    </form>
  );
}

/** The client is saved: Connect Google, or change or forget the client. */
function ReadyToConnect({ testing }: { testing: boolean }) {
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);

  async function forget() {
    setBusy(true);
    const reply = await send("DELETE", `${ENDPOINT}/client`);
    setBusy(false);
    if (reply.ok) showToast({ kind: "success", title: reply.message ?? "Forgot your Google client." });
    else showToast({ kind: "error", title: "Couldn't forget the client", description: reply.error });
  }

  return (
    <section aria-label="Connect Google" className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      <Permissions />
      <Hint>
        Google asks you to choose your account and allow these. The factory refuses anything more, keeps only the refresh token and your
        address, and hands the token to the Assistant&apos;s process alone, which restarts with it.
      </Hint>
      <div className="flex flex-wrap items-center gap-2.5">
        <ConnectButton label="Connect Google" />
        <Button type="button" variant="outline" size="sm" onClick={() => setChanging((open) => !open)} aria-expanded={changing}>
          Change client
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={forget}>
          Forget client
        </Button>
      </div>
      {!changing && <TestingChoice testing={testing} />}
      {changing && <ClientForm onSaved={() => setChanging(false)} />}
    </section>
  );
}

/** The Testing checkbox for the saved client: it turns the 7-day warning on or off. */
function TestingChoice({ testing }: { testing: boolean }) {
  const [busy, setBusy] = useState(false);
  async function change(next: boolean) {
    setBusy(true);
    const reply = await send("PUT", `${ENDPOINT}/client`, { testing: next });
    setBusy(false);
    if (reply.ok) showToast({ kind: "success", title: reply.message ?? "Saved." });
    else showToast({ kind: "error", title: "Couldn't save that", description: reply.error });
  }
  return (
    <label className="flex w-fit items-center gap-2 text-sm">
      <input type="checkbox" checked={testing} disabled={busy} onChange={(event) => change(event.target.checked)} />
      My consent screen is in Testing
    </label>
  );
}

/** Disconnect, after the owner confirms: revokes the grant with Google, deletes the token and restarts the Assistant. */
function DisconnectGoogle() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);

  async function disconnect() {
    setSending(true);
    setError(undefined);
    const reply = await send("DELETE", ENDPOINT);
    setSending(false);
    if (!reply.ok) {
      setError(reply.error);
      return;
    }
    setOpen(false);
    showToast({ kind: "success", title: "Google disconnected", ...(reply.message !== undefined && { description: reply.message }) });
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
        <DialogTitle>Disconnect Google?</DialogTitle>
        <DialogDescription>
          The factory revokes the Assistant&apos;s access with Google, deletes its token and restarts the Assistant without it. Your client
          stays saved, so connecting again is one click.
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
            Disconnect Google
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

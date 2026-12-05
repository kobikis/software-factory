"use client";

import type { ConnectionView, GitHubCheckedPermission } from "@software-factory/foreman";
import {
  connectionDetailRows,
  GITHUB_ASSISTANT_PERMISSIONS,
  GITHUB_NOTIFICATIONS_TOKEN_PAGE,
  GITHUB_PERMISSIONS_NOTE,
  GITHUB_TOKEN_GUIDE,
  GITHUB_TOKEN_PAGE,
} from "@software-factory/foreman/client";
import { ExternalLink } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { showToast } from "@/lib/show-toast";
import { Hint, Step } from "./card-parts";
import { ConnectionCard } from "./connection-card";
import { connectionRequest, type ConnectionReply } from "./request";

/** What the server's GitHub routes answer, besides `ok` and `error` (apps/web/src/server/github-assistant.ts). */
interface GitHubFields {
  /** On a check: whose token it is, which repos it reaches and what it can read. */
  readonly login: string;
  readonly repos: readonly string[];
  readonly repoCount: number;
  readonly moreRepos: boolean;
  readonly permissions: readonly GitHubCheckedPermission[];
  readonly missing: readonly GitHubCheckedPermission[];
  /** The repo the reads were tried on, whether it is public (so issues and pull requests prove nothing), and whether it is empty. */
  readonly checkedOn: string;
  readonly checkedOnPublic: boolean;
  readonly emptyRepo: boolean;
  /** On a refusal: why the token isn't kept. */
  readonly tokenProblem: string;
}

type GitHubAnswer = ConnectionReply<GitHubFields>;

/**
 * The GitHub for the Assistant card: walks the owner through making a
 * fine-grained token with exactly the permissions asked, checks a pasted
 * token with GitHub (whose it is, which repos, what it can read), connects
 * and disconnects; once connected, it takes an optional notifications token.
 * Read-only while the env file sets it.
 */
export function GitHubCard({ connection }: { connection: ConnectionView }) {
  const state = connection.state;
  const details = connection.name === "github-assistant" ? connection.details : {};
  return (
    <ConnectionCard connection={connection} controls={state === "connected" || state === "needs-attention" ? <DisconnectGitHub /> : undefined}>
      {state === "not-connected" && <ConnectGitHub />}
      {state === "needs-attention" && <ConnectGitHub again />}
      {/* Needing attention, either token may be the one GitHub refused: both can be replaced. */}
      {(state === "connected" || (state === "needs-attention" && details.notifications === true)) && !details.notificationsFromEnv && (
        <GitHubNotifications connected={details.notifications === true} />
      )}
    </ConnectionCard>
  );
}

/**
 * The optional notifications token: GitHub's notifications API takes classic
 * tokens only, so it is a second token with nothing but the `notifications`
 * scope. The server checks it with GitHub before saving it.
 */
function GitHubNotifications({ connected }: { connected: boolean }) {
  const id = useId();
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState<{ token?: string; error?: string } | undefined>();
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem(undefined);
    const answer = await connectionRequest<GitHubFields>("POST", "/api/connections/github/notifications", { token });
    setBusy(false);
    if (!answer.ok) {
      setProblem({ ...(answer.tokenProblem !== undefined && { token: answer.tokenProblem }), ...(answer.error !== undefined && { error: answer.error }) });
      return;
    }
    setToken("");
    showToast({ kind: "success", title: "Notifications connected", description: answer.message ?? "The Assistant reads your GitHub notifications." });
  }

  async function remove() {
    setBusy(true);
    setProblem(undefined);
    const answer = await connectionRequest<GitHubFields>("DELETE", "/api/connections/github/notifications");
    setBusy(false);
    if (!answer.ok) {
      setProblem({ error: answer.error ?? "The notifications token wasn't removed." });
      return;
    }
    showToast({ kind: "success", title: "Notifications disconnected", description: answer.message ?? "The notifications token is deleted." });
  }

  return (
    <section aria-label="GitHub notifications" className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      <h3 className="m-0 text-xs font-semibold">Notifications (optional)</h3>
      {connected ? (
        <>
          <Hint>
            The Assistant reads your unread notifications: the morning digest lists review requests and mentions, and a review request waiting on you
            is urgent news once.
          </Hint>
          <div>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={remove}>
              Remove notifications token
            </Button>
          </div>
        </>
      ) : (
        <>
          <Hint>
            Notifications aren&apos;t connected. To have the Assistant tell you about review requests and mentions, add a second token: GitHub&apos;s
            notifications API takes classic tokens only, so make a classic token with only the notifications scope ticked, nothing else.
          </Hint>
          <div>
            <Button asChild variant="outline" size="sm">
              <a href={GITHUB_NOTIFICATIONS_TOKEN_PAGE} target="_blank" rel="noreferrer">
                Make a classic token on GitHub
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </Button>
          </div>
          <form onSubmit={save} aria-label="Notifications token" className="flex max-w-[480px] flex-col gap-3">
            <Label>
              Classic token, notifications scope only
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="ghp_…"
                value={token}
                aria-invalid={problem?.token !== undefined}
                aria-describedby={problem?.token !== undefined ? `${id}-notifications` : `${id}-notifications-hint`}
                onChange={(event) => {
                  setToken(event.target.value);
                  setProblem(undefined);
                }}
              />
              {problem?.token !== undefined ? (
                <span id={`${id}-notifications`} role="alert" className="text-xs font-normal leading-relaxed text-failed">
                  {problem.token}
                </span>
              ) : (
                <span id={`${id}-notifications-hint`} className="font-normal">
                  It starts with ghp_. The factory checks it with GitHub before saving it, and only the Assistant gateway gets it.
                </span>
              )}
            </Label>
            <div>
              <Button type="submit" variant="outline" size="sm" disabled={busy || token === ""}>
                {busy ? "Checking…" : "Check and save"}
              </Button>
            </div>
          </form>
        </>
      )}
      {problem?.error !== undefined && (
        <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
          {problem.error}
        </p>
      )}
    </section>
  );
}

/** The steps to connect GitHub: make a fine-grained token, paste and check it, connect. */
function ConnectGitHub({ again = false }: { again?: boolean }) {
  const id = useId();
  const [token, setToken] = useState("");
  const [checked, setChecked] = useState<Extract<GitHubAnswer, { ok: true }> | undefined>();
  const [problems, setProblems] = useState<Extract<GitHubAnswer, { ok: false }> | undefined>();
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
    const answer = await connectionRequest<GitHubFields>("POST", "/api/connections/github/check", { token });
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
    const answer = await connectionRequest<GitHubFields>("POST", "/api/connections/github", { token });
    setBusy(undefined);
    if (!answer.ok) {
      setProblems(answer);
      if (answer.tokenProblem !== undefined) setChecked(undefined);
      return;
    }
    setToken("");
    setChecked(undefined);
    showToast({ kind: "success", title: "GitHub connected", description: answer.message ?? "The Assistant searches your GitHub issues and pull requests." });
  }

  const tokenProblem = problems?.tokenProblem;
  const found =
    checked?.ok && checked.login !== undefined
      ? connectionDetailRows({
          name: "github-assistant",
          state: "connected",
          details: {
            login: checked.login,
            ...(checked.repos !== undefined && { repos: checked.repos }),
            ...(checked.repoCount !== undefined && { repoCount: checked.repoCount }),
            ...(checked.permissions !== undefined && { permissions: checked.permissions }),
            ...(checked.missing !== undefined && { missing: checked.missing }),
            ...(checked.moreRepos !== undefined && { moreRepos: checked.moreRepos }),
            ...(checked.checkedOn !== undefined && { checkedOn: checked.checkedOn }),
            ...(checked.checkedOnPublic !== undefined && { checkedOnPublic: checked.checkedOnPublic }),
            ...(checked.emptyRepo !== undefined && { emptyRepo: checked.emptyRepo }),
          },
        })
      : [];
  return (
    <section aria-label={again ? "Connect GitHub again" : "Connect GitHub"} className="flex flex-col gap-3 border-t border-border-subtle pt-4">
      {again && <Hint>Paste a token again to replace the stored one.</Hint>}
      <ol className="m-0 flex list-none flex-col gap-5 p-0">
        <Step number={1} title="Make a fine-grained token">
          <Hint>
            On GitHub, make a fine-grained personal access token for the Assistant alone. Under Repository access, pick Only select repositories and
            choose the repos it should read. Under Repository permissions, set exactly these, and nothing else:
          </Hint>
          <ul aria-label="Permissions to set" className="m-0 flex max-w-[480px] list-none flex-col gap-1 rounded-lg border border-border-subtle p-3 text-xs">
            {GITHUB_ASSISTANT_PERMISSIONS.map((permission) => (
              <li key={permission.name} className="flex justify-between gap-3">
                <span>{permission.name}</span>
                <span className="text-muted-foreground">{permission.access}</span>
              </li>
            ))}
          </ul>
          <Hint>{GITHUB_PERMISSIONS_NOTE}</Hint>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" size="sm">
              <a href={GITHUB_TOKEN_PAGE} target="_blank" rel="noreferrer">
                Make a token on GitHub
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </Button>
            <a href={GITHUB_TOKEN_GUIDE} target="_blank" rel="noreferrer" className="text-xs text-link hover:underline">
              GitHub&apos;s guide to fine-grained tokens
            </a>
          </div>
        </Step>

        <Step number={2} title="Paste it">
          <form onSubmit={check} aria-label="GitHub token" className="flex max-w-[480px] flex-col gap-3">
            <Label>
              Fine-grained token
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="github_pat_…"
                value={token}
                aria-invalid={tokenProblem !== undefined}
                aria-describedby={tokenProblem !== undefined ? `${id}-token` : `${id}-token-hint`}
                onChange={(event) => changeToken(event.target.value)}
              />
              {tokenProblem !== undefined ? (
                <span id={`${id}-token`} role="alert" className="text-xs font-normal leading-relaxed text-failed">
                  {tokenProblem}
                </span>
              ) : (
                <span id={`${id}-token-hint`} className="font-normal">
                  It starts with github_pat_
                </span>
              )}
            </Label>
            <div>
              <Button type="submit" variant="outline" size="sm" disabled={busy !== undefined || token === ""}>
                {busy === "checking" ? "Checking…" : "Check token"}
              </Button>
            </div>
            <Hint>
              The factory asks GitHub whose token this is and what it can do before it saves anything. A saved token goes into the Keychain, only the
              Assistant gateway gets it, and it never shows again.
            </Hint>
          </form>
        </Step>

        {checked?.ok && (
          <Step number={3} title="Connect">
            <dl role="status" aria-label="What GitHub says" className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              {found.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd className="m-0">{row.value}</dd>
                </div>
              ))}
            </dl>
            <div>
              <Button type="button" size="sm" disabled={busy !== undefined} onClick={connect}>
                {busy === "connecting" ? "Connecting…" : "Connect GitHub"}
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

/** Disconnect, after the owner confirms: deletes the token and restarts the Assistant without it. */
function DisconnectGitHub() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);

  async function disconnect() {
    setSending(true);
    setError(undefined);
    const answer = await connectionRequest<GitHubFields>("DELETE", "/api/connections/github");
    setSending(false);
    if (!answer.ok) {
      setError(answer.error ?? "GitHub didn't disconnect.");
      return;
    }
    setOpen(false);
    showToast({ kind: "success", title: "GitHub disconnected", description: answer.message ?? "The Assistant's GitHub token is deleted." });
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
        <DialogTitle>Disconnect GitHub?</DialogTitle>
        <DialogDescription>
          The factory deletes the Assistant&apos;s GitHub token and restarts the Assistant without it. The token itself stays on GitHub until you
          delete it there.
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
            Disconnect GitHub
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

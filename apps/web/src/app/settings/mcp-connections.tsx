"use client";

import type { McpAgentRole, McpConnectionStatus, McpConnectionView, McpSignIn, McpToolDefinition, McpToolDriftKind, McpToolSwitch, McpToolView } from "@software-factory/foreman";
import {
  mcpAccessCell,
  MCP_AGENT_ROLE_GROUPS,
  MCP_AGENT_ROLES,
  MCP_CONNECTION_NAME_LIMIT,
  MCP_CONNECTION_STATUS_LABELS,
  MCP_CONNECTION_WARNING,
  MCP_HEADER_NAME_LIMIT,
  MCP_PM_ROLE_NOTE,
  MCP_SIGN_IN_LABELS,
  MCP_SIGN_IN_METHODS,
  MCP_SIGN_IN_OUTCOME_MESSAGES,
  MCP_TOOL_DRIFT_LABELS,
  MCP_TOOL_SWITCH_LABELS,
  MCP_TOOL_SWITCH_VALUES,
  MCP_VERIFIER_ROW,
  mcpAgentRoleLabel,
  mcpOAuthText,
  mcpTokenHeaderText,
  mcpToolInputs,
} from "@software-factory/foreman/client";
import { ChevronDown, ChevronRight, CircleAlert, CircleCheck, KeyRound, Lock, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CollapseButton } from "@/components/collapse-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { useCollapsed } from "@/hooks/use-collapsed";
import { useForemanOrders } from "@/hooks/use-foreman";
import { TONE_CLASSES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { connectionRequest } from "./connections/request";
import { sendCommand } from "../send-command";

const STATUS_TONES: Readonly<Record<McpConnectionStatus, Tone>> = {
  connected: "done",
  "not-connected": "muted",
  "needs-attention": "needsYou",
};

const DRIFT_TONES: Readonly<Record<McpToolDriftKind, Tone>> = {
  changed: "needsYou",
  new: "working",
  gone: "muted",
};

/** Where this browser remembers which connection cards the owner collapsed. */
const COLLAPSED_KEY = "sf.mcp.collapsed";

const SWITCH_CHOICES = MCP_TOOL_SWITCH_VALUES.map((value) => ({ value, label: MCP_TOOL_SWITCH_LABELS[value].label }));

type SignInOutcome = keyof typeof MCP_SIGN_IN_OUTCOME_MESSAGES;

/**
 * Connect for an OAuth connection: the factory reads where to sign in and
 * answers with the consent page, where the browser goes; or why it can't.
 */
async function connect(name: string): Promise<string | undefined> {
  const reply = await connectionRequest<{ url: string }>("POST", "/api/connections/mcp/start", { name });
  if (reply.ok && typeof reply.url === "string") {
    window.location.assign(reply.url);
    return undefined;
  }
  return reply.ok ? "The factory didn't say where to sign in." : reply.error;
}

/** What came back from an OAuth sign-in, from the page's `?mcp=<name>&sign-in=<outcome>` (set by the callback), once: the URL is tidied afterwards. */
function useSignInOutcome(): { name: string; outcome: SignInOutcome } | undefined {
  const [outcome, setOutcome] = useState<{ name: string; outcome: SignInOutcome } | undefined>();
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const word = params.get("sign-in");
    if (word === null || !Object.hasOwn(MCP_SIGN_IN_OUTCOME_MESSAGES, word)) return;
    setOutcome({ name: params.get("mcp") ?? "", outcome: word as SignInOutcome });
    params.delete("sign-in");
    params.delete("mcp");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest === "" ? "" : `?${rest}`}${window.location.hash}`);
  }, []);
  return outcome;
}

/** A collapsed card's one line: its agent roles and tools. */
function summary(connection: McpConnectionView): string {
  const roles = connection.roles.length === 0 ? "No agent roles" : `${connection.roles.length} agent role${connection.roles.length === 1 ? "" : "s"}`;
  const tools = connection.tools.length === 0 ? "no tools" : `${connection.tools.length} tool${connection.tools.length === 1 ? "" : "s"}`;
  return `${roles} · ${tools}`;
}

/**
 * Factory settings' MCP connections (ADR-0023): a card per remote MCP server
 * the owner linked, live from the Foreman's event stream, and the Add MCP
 * connection form. Each card shows its status, the warning, its agent
 * roles (the Verifier locked), its Target Repos, and its tools as the
 * factory last listed them, each with its Off / Ask / On switch.
 */
export function McpConnections() {
  const { mcpConnections, orders, status } = useForemanOrders();
  const signedIn = useSignInOutcome();
  // The card and agent role the owner last picked in the Access table; `seq` opens it again on every click.
  const [at, setAt] = useState<{ name: string; role: McpAgentRole; seq: number } | undefined>();
  if (status !== "Live" && mcpConnections.length === 0) {
    return <Skeleton aria-hidden className="h-24 rounded-xl" />;
  }
  const knownRepos = [...new Set(orders.flatMap((order) => order.targetRepos))].sort();
  return (
    <div className="flex flex-col gap-4">
      {mcpConnections.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">No MCP connections yet.</p>
      ) : (
        <>
          <AccessTable connections={mcpConnections} onPick={(name, role) => setAt({ name, role, seq: (at?.seq ?? 0) + 1 })} />
          {mcpConnections.map((connection) => (
            <McpConnectionCard
              key={connection.name}
              connection={connection}
              knownRepos={knownRepos}
              {...(at?.name === connection.name && { at })}
              {...(signedIn?.name === connection.name && { signInOutcome: signedIn.outcome })}
            />
          ))}
        </>
      )}
      <AddMcpConnection />
    </div>
  );
}

/** A cell's words: the role isn't ticked, or its tools counted by switch. */
function accessText(connection: McpConnectionView, role: McpAgentRole): string {
  const cell = mcpAccessCell(connection, role);
  return cell.ticked ? `${cell.on} On · ${cell.ask} Ask · ${cell.off} Off` : "Not ticked";
}

/**
 * The Access table: agent roles as rows (the Verifier locked), connections
 * as columns, and in each cell how many of the connection's tools are On,
 * Ask and Off for the role, Changed and New tools counting as Off, or that
 * the role isn't ticked. Clicking a cell opens that card at that role.
 */
function AccessTable({ connections, onPick }: { connections: readonly McpConnectionView[]; onPick: (name: string, role: McpAgentRole) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <h3 id={`${id}-title`} className="m-0 text-xs font-medium">
        Access
      </h3>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
        Each agent role&apos;s tools of each connection. A tool the server changed or added counts as Off until you review it. Click a cell to open that connection at that role.
      </p>
      <div className="overflow-x-auto rounded-lg border border-border-subtle">
        <table aria-labelledby={`${id}-title`} className="w-full border-collapse text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="sticky left-0 bg-card px-3 py-2 font-medium">
                Agent role
              </th>
              {connections.map((connection) => (
                <th key={connection.name} scope="col" className="px-3 py-2 font-mono font-medium whitespace-nowrap">
                  {connection.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MCP_AGENT_ROLES.map((role) => (
              <tr key={role} className="border-t border-border-subtle">
                <th scope="row" className="sticky left-0 bg-card px-3 py-1 text-left font-medium whitespace-nowrap">
                  {mcpAgentRoleLabel(role)}
                </th>
                {connections.map((connection) => {
                  const text = accessText(connection, role);
                  return (
                    <td key={connection.name} className="px-1.5 py-1">
                      <button
                        type="button"
                        aria-label={`${connection.name} for ${mcpAgentRoleLabel(role)}: ${text}`}
                        onClick={() => onPick(connection.name, role)}
                        className={cn(
                          "w-full rounded px-1.5 py-1 text-left whitespace-nowrap tabular-nums hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          !mcpAccessCell(connection, role).ticked && "text-muted-foreground",
                        )}
                      >
                        {text}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr className="border-t border-border-subtle text-muted-foreground">
              <th scope="row" className="sticky left-0 bg-card px-3 py-1.5 text-left font-medium whitespace-nowrap">
                <span className="inline-flex items-center gap-1.5">
                  {MCP_VERIFIER_ROW.label}
                  <Lock aria-hidden className="size-3" />
                </span>
              </th>
              {connections.map((connection) => (
                <td key={connection.name} title={MCP_VERIFIER_ROW.reason} className="px-3 py-1.5">
                  Never
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: McpConnectionStatus }) {
  const tone = TONE_CLASSES[STATUS_TONES[status]];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", tone.tint, tone.text)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", tone.fill)} />
      {MCP_CONNECTION_STATUS_LABELS[status]}
    </span>
  );
}

function McpConnectionCard({
  connection,
  knownRepos,
  at,
  signInOutcome,
}: {
  connection: McpConnectionView;
  knownRepos: readonly string[];
  at?: { role: McpAgentRole; seq: number };
  signInOutcome?: SignInOutcome;
}) {
  const id = useId();
  const [collapsed, setCollapsed] = useCollapsed(COLLAPSED_KEY, connection.name);
  const [checking, setChecking] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | undefined>();
  async function signIn() {
    setConnecting(true);
    setConnectError(undefined);
    const problem = await connect(connection.name);
    if (problem !== undefined) {
      setConnecting(false);
      setConnectError(problem);
    }
  }
  // The card's own word for why a Connect failed outlives the request's.
  const signInProblem = connection.signInProblem ?? connectError;
  const cardRef = useRef<HTMLElement>(null);
  // Picked in the Access table: open the card, then go to the role's box once it shows.
  const [goTo, setGoTo] = useState<McpAgentRole | undefined>();
  useEffect(() => {
    if (at === undefined) return;
    setGoTo(at.role);
    // Each pick (`seq`) opens the card once, even at the same role.
  }, [at?.seq]);
  useEffect(() => {
    if (goTo === undefined) return;
    if (collapsed) {
      setCollapsed(false);
      return;
    }
    const box = cardRef.current?.querySelector<HTMLInputElement>(`input[data-mcp-role="${goTo}"]`);
    box?.scrollIntoView({ block: "center" });
    box?.focus({ preventScroll: true });
    setGoTo(undefined);
  }, [goTo, collapsed, setCollapsed]);
  async function check() {
    setChecking(true);
    await sendCommand({ type: "CheckMcpConnection", name: connection.name, from: "ui" });
    setChecking(false);
  }
  return (
    <section ref={cardRef} aria-labelledby={`${id}-name`} className="flex flex-col gap-3 rounded-lg border border-border-subtle p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-1.5">
          <CollapseButton name={connection.name} collapsed={collapsed} controls={`${id}-body`} onChange={setCollapsed} />
          <div className="flex min-w-0 flex-col gap-1">
            <h3 id={`${id}-name`} className="m-0 font-mono text-sm font-semibold">
              {connection.name}
            </h3>
            <code className="text-xs break-all text-muted-foreground">{connection.url}</code>
            {collapsed && <span className="text-xs text-muted-foreground">{summary(connection)}</span>}
          </div>
        </div>
        <StatusBadge status={connection.status} />
      </header>

      {connection.problem !== undefined && (
        <p className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          {connection.problem}
        </p>
      )}
      {signInOutcome === "connected" && connection.signInProblem === undefined && (
        <p role="status" className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.done.text)}>
          <CircleCheck aria-hidden className="mt-px size-3.5 shrink-0" />
          {MCP_SIGN_IN_OUTCOME_MESSAGES.connected}
        </p>
      )}
      {signInProblem !== undefined && (
        <p role={connectError !== undefined || signInOutcome !== undefined ? "alert" : undefined} className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          {signInProblem}
        </p>
      )}
      <div id={`${id}-body`} hidden={collapsed} className="flex flex-col gap-4">
        <p role="note" className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          {MCP_CONNECTION_WARNING}
        </p>
        {connection.signIn === "header-token" && (
          <p className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <KeyRound aria-hidden className="mt-px size-3.5 shrink-0" />
            <span>
              Signs in with a token kept in the Keychain, sent as <code className="text-foreground">{mcpTokenHeaderText(connection.header)}</code>
            </span>
          </p>
        )}
        {connection.oauth !== undefined && (
          <p className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <KeyRound aria-hidden className="mt-px size-3.5 shrink-0" />
            {mcpOAuthText(connection.oauth)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          {connection.signIn === "oauth" && (
            <Button type="button" size="sm" disabled={connecting} onClick={() => void signIn()}>
              {connecting ? "Connecting…" : connection.oauth?.signedIn ? "Connect again" : "Connect"}
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" disabled={checking} onClick={check}>
            {checking ? "Checking…" : "Check"}
          </Button>
          {connection.signIn === "header-token" && <ReplaceToken connection={connection} />}
          {connection.signIn === "oauth" && <PasteClient connection={connection} />}
          <EditConnection connection={connection} />
          <RemoveConnection name={connection.name} />
        </div>
        <AgentRoles connection={connection} />
        <TargetRepos connection={connection} knownRepos={knownRepos} />
        {connection.tools.length > 0 ? (
          <ul aria-label={`Tools of ${connection.name}`} className="m-0 flex list-none flex-col divide-y divide-border-subtle border-t border-border-subtle p-0">
            {connection.tools.map((tool) => (
              <ToolRow key={tool.name} connection={connection} tool={tool} />
            ))}
          </ul>
        ) : (
          connection.status === "connected" && <p className="m-0 text-xs text-muted-foreground">The server lists no tools.</p>
        )}
      </div>
    </section>
  );
}

/**
 * The agent roles that may use the connection: a box per role, the
 * All Implementers and All Reviewers shortcuts, and the Verifier locked.
 */
function AgentRoles({ connection }: { connection: McpConnectionView }) {
  const id = useId();
  const [sending, setSending] = useState(false);
  async function save(roles: readonly McpAgentRole[]) {
    setSending(true);
    await sendCommand({ type: "SetMcpConnectionRoles", name: connection.name, roles, from: "ui" });
    setSending(false);
  }
  const ticked = new Set(connection.roles);
  const toggle = (role: McpAgentRole, on: boolean) => save(MCP_AGENT_ROLES.filter((each) => (each === role ? on : ticked.has(each))));
  return (
    <fieldset disabled={sending} aria-labelledby={`${id}-legend`} className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend id={`${id}-legend`} className="text-xs font-medium">
        Agent roles that may use {connection.name}
      </legend>
      <div className="flex flex-wrap gap-2">
        {Object.values(MCP_AGENT_ROLE_GROUPS).map((group) => {
          const all = group.roles.every((role) => ticked.has(role));
          return (
            <Button
              key={group.label}
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={all}
              onClick={() => void save(MCP_AGENT_ROLES.filter((role) => (group.roles.includes(role) ? !all : ticked.has(role))))}
            >
              {group.label}
            </Button>
          );
        })}
      </div>
      <ul className="m-0 grid list-none gap-x-4 gap-y-2 p-0 sm:grid-cols-2">
        {MCP_AGENT_ROLES.map((role) => (
          <li key={role} className="flex flex-col gap-0.5">
            <label className="flex min-h-6 items-center gap-2 text-xs">
              <input
                type="checkbox"
                data-mcp-role={role}
                className="size-3.5 accent-primary"
                checked={ticked.has(role)}
                onChange={(event) => void toggle(role, event.target.checked)}
              />
              {mcpAgentRoleLabel(role)}
            </label>
            {role === "pm" && <span className="pl-5.5 text-2xs leading-relaxed text-muted-foreground">{MCP_PM_ROLE_NOTE}</span>}
          </li>
        ))}
        <li className="flex flex-col gap-0.5">
          <label className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" className="size-3.5" checked={false} disabled aria-describedby={`${id}-verifier`} />
            {MCP_VERIFIER_ROW.label}
            <Lock aria-hidden className="size-3" />
          </label>
          <span id={`${id}-verifier`} className="pl-5.5 text-2xs leading-relaxed text-muted-foreground">
            {MCP_VERIFIER_ROW.reason}
          </span>
        </li>
      </ul>
    </fieldset>
  );
}

/** The Target Repos the connection serves: the factory's known repos, and any other typed in. */
function TargetRepos({ connection, knownRepos }: { connection: McpConnectionView; knownRepos: readonly string[] }) {
  const id = useId();
  const [sending, setSending] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | undefined>();
  const repos = [...new Set([...knownRepos, ...connection.targetRepos])].sort();
  async function save(targetRepos: readonly string[]) {
    setSending(true);
    setError(undefined);
    const result = await sendCommand({ type: "SetMcpConnectionRepos", name: connection.name, targetRepos, from: "ui" });
    setSending(false);
    if (!result.ok) setError(result.error);
    return result.ok;
  }
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const repo = typed.trim();
    if (repo === "") return;
    if (await save([...connection.targetRepos, repo])) setTyped("");
  }
  return (
    <div className="flex flex-col gap-2">
      <fieldset disabled={sending} aria-labelledby={`${id}-legend`} className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend id={`${id}-legend`} className="text-xs font-medium">
          Target Repos {connection.name} serves
        </legend>
        {repos.length === 0 ? (
          <p className="m-0 text-xs text-muted-foreground">No Target Repos yet: add one below.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {repos.map((repo) => (
              <li key={repo}>
                <label className="flex min-h-6 items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={connection.targetRepos.includes(repo)}
                    onChange={(event) => void save(event.target.checked ? [...connection.targetRepos, repo] : connection.targetRepos.filter((each) => each !== repo))}
                  />
                  <code>{repo}</code>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <form aria-label={`Add a Target Repo to ${connection.name}`} onSubmit={add} className="flex flex-wrap items-end gap-2">
        <Label className="min-w-0 flex-1">
          Another Target Repo
          <Input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="owner/name or local/…" autoComplete="off" spellCheck={false} />
        </Label>
        <Button type="submit" variant="outline" size="sm" disabled={sending}>
          Add repo
        </Button>
      </form>
      {error !== undefined && (
        <p role="alert" className={cn("m-0 text-xs", TONE_CLASSES.needsYou.text)}>
          {error}
        </p>
      )}
    </div>
  );
}

/** The token field and the header it goes in, for the Add form and Replace token. */
function TokenFields({ token, setToken, header, setHeader }: { token: string; setToken: (value: string) => void; header: string; setHeader: (value: string) => void }) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,180px)]">
        <Label>
          Token
          <Input value={token} onChange={(event) => setToken(event.target.value)} type="password" autoComplete="off" spellCheck={false} required />
        </Label>
        <Label>
          Header
          <Input value={header} onChange={(event) => setHeader(event.target.value)} maxLength={MCP_HEADER_NAME_LIMIT} placeholder="Authorization" autoComplete="off" spellCheck={false} />
        </Label>
      </div>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
        The token is kept in the Keychain and used only by the factory&apos;s MCP client; it is never shown again. Leave Header empty to send{" "}
        <code>Authorization: Bearer &lt;token&gt;</code>, or name the header your server reads, such as <code>X-Api-Key</code>, to send the token there as it is.
      </p>
    </>
  );
}

/** The client ID and secret fields, for a server that doesn't register clients by itself. */
function ClientFields({
  clientId,
  setClientId,
  clientSecret,
  setClientSecret,
  required,
}: {
  clientId: string;
  setClientId: (value: string) => void;
  clientSecret: string;
  setClientSecret: (value: string) => void;
  required: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Label>
        Client ID
        <Input value={clientId} onChange={(event) => setClientId(event.target.value)} autoComplete="off" spellCheck={false} required={required} />
      </Label>
      <Label>
        Client secret
        <Input value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} type="password" autoComplete="off" spellCheck={false} />
      </Label>
    </div>
  );
}

/** Client ID: a client the owner registered with the server by hand, for one that doesn't register clients itself. The owner connects again with it. */
function PasteClient({ connection }: { connection: McpConnectionView }) {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  return (
    <CommandDialog
      trigger="Client ID"
      title={`A client for ${connection.name}`}
      description={
        <>
          For a server that doesn&apos;t register clients by itself: register the factory with it (its redirect URI ends in <code>/api/connections/mcp/callback</code>),
          paste the client ID (and secret, if it gave one), then Connect. They are kept in the Keychain and never shown again.
        </>
      }
      submitLabel="Save client"
      onOpen={() => {
        setClientId("");
        setClientSecret("");
      }}
      submit={() => sendCommand({ type: "EditMcpConnection", name: connection.name, clientId: clientId.trim(), clientSecret: clientSecret.trim(), from: "ui" })}
    >
      <ClientFields clientId={clientId} setClientId={setClientId} clientSecret={clientSecret} setClientSecret={setClientSecret} required />
    </CommandDialog>
  );
}

function ErrorLine({ error }: { error: string | undefined }) {
  if (error === undefined) return null;
  return (
    <p role="alert" className={cn("m-0 text-xs", TONE_CLASSES.needsYou.text)}>
      {error}
    </p>
  );
}

/** A dialog with a form that sends one command, closing when it works. */
function CommandDialog({
  trigger,
  title,
  description,
  submit,
  submitLabel,
  children,
  onOpen,
}: {
  trigger: string;
  title: string;
  description: ReactNode;
  submit: () => Promise<{ ok: true } | { ok: false; error: string }>;
  submitLabel: string;
  children: ReactNode;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  function openChange(next: boolean) {
    setOpen(next);
    setError(undefined);
    if (next) onOpen();
  }
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    const result = await submit();
    setSending(false);
    if (!result.ok) setError(result.error);
    else setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {trigger}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <form aria-label={title} onSubmit={send} className="flex flex-col gap-3">
          {children}
          <ErrorLine error={error} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={sending}>
              {sending ? "Saving…" : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Replace token: a new token (and header) for a header-token connection; the factory lists the tools again with it. */
function ReplaceToken({ connection }: { connection: McpConnectionView }) {
  const [token, setToken] = useState("");
  const [header, setHeader] = useState(connection.header ?? "");
  return (
    <CommandDialog
      trigger="Replace token"
      title={`Replace the token for ${connection.name}`}
      description="The new token replaces the old one in the Keychain, and the factory lists the tools again with it."
      submitLabel="Save token"
      onOpen={() => {
        setToken("");
        setHeader(connection.header ?? "");
      }}
      submit={() => sendCommand({ type: "EditMcpConnection", name: connection.name, signIn: "header-token", token, header: header.trim(), from: "ui" })}
    >
      <TokenFields token={token} setToken={setToken} header={header} setHeader={setHeader} />
    </CommandDialog>
  );
}

/** Rename or re-point: either makes the owner review every tool again; a new URL lists the new server's tools, all Off. */
function EditConnection({ connection }: { connection: McpConnectionView }) {
  const [name, setName] = useState(connection.name);
  const [url, setUrl] = useState(connection.url);
  const [token, setToken] = useState("");
  const [header, setHeader] = useState(connection.header ?? "");
  const newUrl = url.trim() !== connection.url;
  return (
    <CommandDialog
      trigger="Rename or change URL"
      title={`Rename or change the URL of ${connection.name}`}
      description="Either way you review every tool again before a Run can use it. A new URL is a new server: its tools are listed afresh, all Off, and a header token is asked for again."
      submitLabel="Save"
      onOpen={() => {
        setName(connection.name);
        setUrl(connection.url);
        setToken("");
        setHeader(connection.header ?? "");
      }}
      submit={() =>
        sendCommand({
          type: "EditMcpConnection",
          name: connection.name,
          ...(name.trim() !== connection.name && { newName: name.trim() }),
          ...(newUrl && { url: url.trim() }),
          ...(newUrl && connection.signIn === "header-token" && { token, header: header.trim() }),
          from: "ui",
        })
      }
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)]">
        <Label>
          Name
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={MCP_CONNECTION_NAME_LIMIT} autoComplete="off" required />
        </Label>
        <Label>
          URL
          <Input value={url} onChange={(event) => setUrl(event.target.value)} type="url" autoComplete="off" required />
        </Label>
      </div>
      {newUrl && connection.signIn === "header-token" && <TokenFields token={token} setToken={setToken} header={header} setHeader={setHeader} />}
    </CommandDialog>
  );
}

function RemoveConnection({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  async function remove() {
    setSending(true);
    const result = await sendCommand({ type: "RemoveMcpConnection", name, from: "ui" });
    setSending(false);
    if (result.ok) setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          Remove
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Remove {name}?</DialogTitle>
        <DialogDescription>
          No Run can use it from then on, its agent roles, Target Repos, switches and reviews are forgotten, and its token or OAuth sign-in, if it has one, is deleted from the
          Keychain. The server isn&apos;t asked to revoke an OAuth sign-in.
        </DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" disabled={sending} onClick={remove}>
            Remove {name}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A tool's definition as its row shows it: what Mark reviewed pins. */
function shownDefinition(tool: McpToolView): McpToolDefinition {
  return { name: tool.name, ...(tool.description !== undefined && { description: tool.description }), inputSchema: tool.inputSchema };
}

function DriftBadge({ drift }: { drift: McpToolDriftKind }) {
  const tone = TONE_CLASSES[DRIFT_TONES[drift]];
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-px text-2xs font-medium", tone.tint, tone.text)}>{MCP_TOOL_DRIFT_LABELS[drift].label}</span>;
}

/** One side of a change: what the owner reviewed, or what the server lists now. */
function Side({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-2xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** What a changed tool's server changed, part by part: as reviewed, and as listed now. */
function WhatChanged({ tool, was }: { tool: McpToolView; was: McpToolDefinition }) {
  const descriptionChanged = (was.description ?? "") !== (tool.description ?? "");
  const reviewedSchema = JSON.stringify(was.inputSchema, null, 2);
  const now = JSON.stringify(tool.inputSchema, null, 2);
  const text = (value: string | undefined) => (value === undefined || value === "" ? <em className="text-muted-foreground">No description</em> : value);
  return (
    <section aria-label={`What changed in ${tool.name}`} className={cn("flex flex-col gap-2 rounded-md border p-2.5", TONE_CLASSES.needsYou.border)}>
      {descriptionChanged && (
        <div role="group" aria-label="Description" className="grid gap-2 sm:grid-cols-2">
          <Side label="Reviewed description">
            <p className="m-0 text-xs leading-relaxed whitespace-pre-wrap">{text(was.description)}</p>
          </Side>
          <Side label="Description now">
            <p className="m-0 text-xs leading-relaxed whitespace-pre-wrap">{text(tool.description)}</p>
          </Side>
        </div>
      )}
      {reviewedSchema !== now && (
        <div role="group" aria-label="Inputs" className="grid gap-2 sm:grid-cols-2">
          <Side label="Reviewed input schema">
            <pre tabIndex={0} className="m-0 max-h-48 overflow-auto rounded bg-muted p-2 text-2xs">
              {reviewedSchema}
            </pre>
          </Side>
          <Side label="Input schema now">
            <pre tabIndex={0} className="m-0 max-h-48 overflow-auto rounded bg-muted p-2 text-2xs">
              {now}
            </pre>
          </Side>
        </div>
      )}
    </section>
  );
}

/**
 * One tool: its name, description and inputs, and its Off / Ask / On
 * switch for every agent role, or per ticked role; or, for a tool the
 * server changed or added, Mark reviewed; for one it dropped, Forget.
 */
function ToolRow({ connection, tool }: { connection: McpConnectionView; tool: McpToolView }) {
  const inputs = mcpToolInputs(tool.inputSchema);
  const [sending, setSending] = useState(false);
  const [perRole, setPerRole] = useState(tool.split);
  async function choose(next: McpToolSwitch, role?: McpAgentRole) {
    setSending(true);
    await sendCommand({ type: "SetMcpToolSwitch", name: connection.name, tool: tool.name, switch: next, ...(role !== undefined && { role }), from: "ui" });
    setSending(false);
  }
  async function review() {
    setSending(true);
    await sendCommand({ type: "ReviewMcpTool", name: connection.name, tool: tool.name, ...(tool.drift !== "gone" && { definition: shownDefinition(tool) }), from: "ui" });
    setSending(false);
  }
  const detailsId = useId();
  const needsReview = tool.drift !== undefined;
  const alwaysOpen = needsReview || tool.unusable !== undefined;
  const [open, setOpen] = useState(false);
  const hasDetails = tool.description !== undefined || inputs.length > 0;
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 max-w-[520px] flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {hasDetails && !alwaysOpen && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={detailsId}
                aria-label={`Details of ${tool.name}`}
                onClick={() => setOpen(!open)}
                className="-ml-1 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {open ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
              </button>
            )}
            <code className="text-xs font-semibold break-all">{tool.name}</code>
            {tool.drift !== undefined && <DriftBadge drift={tool.drift} />}
          </div>
          <div id={detailsId} hidden={!(alwaysOpen || open)} className="flex flex-col gap-1.5">
            {tool.description !== undefined && <p className="m-0 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">{tool.description}</p>}
            {inputs.length > 0 && (
              <ul aria-label={`Inputs of ${tool.name}`} className="m-0 flex list-none flex-col gap-0.5 p-0 text-2xs text-muted-foreground">
                {inputs.map((input) => (
                  <li key={input.name} className="flex flex-wrap gap-x-1.5">
                    <code className="text-foreground">{input.name}</code>
                    <span>{input.type}</span>
                    {input.required && <span className="font-medium">required</span>}
                    {input.description !== undefined && <span>{input.description}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {tool.drift !== undefined && (
            <p className={cn("m-0 text-xs leading-relaxed", tool.drift === "changed" ? TONE_CLASSES.needsYou.text : "text-muted-foreground")}>{MCP_TOOL_DRIFT_LABELS[tool.drift].note}</p>
          )}
          {tool.drift === "changed" && tool.was !== undefined && <WhatChanged tool={tool} was={tool.was} />}
          {tool.unusable !== undefined && (
            <p className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
              <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
              {tool.unusable}
            </p>
          )}
        </div>
        <div className="flex flex-col items-end gap-2">
          {needsReview && (
            <Button type="button" size="sm" disabled={sending} onClick={() => void review()}>
              {tool.drift === "gone" ? "Forget" : "Mark reviewed"}
            </Button>
          )}
          {tool.drift !== "gone" && tool.unusable === undefined && (
            <fieldset disabled={sending} className="m-0 flex flex-col items-end gap-1.5 border-0 p-0">
              {!perRole && <SegmentedControl label={`${tool.name} for every agent role`} value={tool.split ? undefined : tool.switch} onChange={(next) => void choose(next)} choices={SWITCH_CHOICES} />}
              <button type="button" aria-expanded={perRole} onClick={() => setPerRole(!perRole)} className="text-2xs text-muted-foreground underline-offset-2 hover:underline">
                {perRole ? "One switch for every agent role" : "Set per agent role"}
              </button>
            </fieldset>
          )}
        </div>
      </div>
      {perRole && tool.drift !== "gone" && tool.unusable === undefined && (
        <fieldset disabled={sending} className="m-0 border-0 p-0">
          {connection.roles.length === 0 ? (
            <p className="m-0 text-xs text-muted-foreground">Tick agent roles above to set {tool.name} per role.</p>
          ) : (
            <ul aria-label={`${tool.name} per agent role`} className="m-0 flex list-none flex-col gap-1.5 p-0">
              {connection.roles.map((role) => (
                <li key={role} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs">{mcpAgentRoleLabel(role)}</span>
                  <SegmentedControl label={`${tool.name} for ${mcpAgentRoleLabel(role)}`} value={tool.switches[role]} onChange={(next) => void choose(next, role)} choices={SWITCH_CHOICES} />
                </li>
              ))}
            </ul>
          )}
        </fieldset>
      )}
    </li>
  );
}

/** The Add MCP connection form: a name, an HTTPS URL and a sign-in method. The factory checks the URL before it keeps anything. */
function AddMcpConnection() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [signIn, setSignIn] = useState<McpSignIn>("none");
  const [token, setToken] = useState("");
  const [header, setHeader] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const id = useId();

  function reset() {
    setName("");
    setUrl("");
    setSignIn("none");
    setToken("");
    setHeader("");
    setClientId("");
    setClientSecret("");
    setError(undefined);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    const credential =
      signIn === "header-token"
        ? { token, header: header.trim() }
        : signIn === "oauth" && clientId.trim() !== ""
          ? { clientId: clientId.trim(), ...(clientSecret.trim() !== "" && { clientSecret: clientSecret.trim() }) }
          : {};
    const added = name.trim();
    const result = await sendCommand({ type: "AddMcpConnection", name: added, url: url.trim(), signIn, ...credential, from: "ui" });
    if (!result.ok) {
      setSending(false);
      setError(result.error);
      return;
    }
    // An OAuth connection goes straight on to Connect; if it can't start, its card says why.
    if (signIn === "oauth" && (await connect(added)) === undefined) return;
    setSending(false);
    reset();
    setOpen(false);
  }

  if (!open) {
    return (
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          Add MCP connection
        </Button>
      </div>
    );
  }
  return (
    <form aria-label="Add MCP connection" onSubmit={submit} className="flex flex-col gap-3 rounded-lg border border-border-subtle p-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)]">
        <Label>
          Name
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={MCP_CONNECTION_NAME_LIMIT} placeholder="notes" autoComplete="off" required />
        </Label>
        <Label>
          URL
          <Input value={url} onChange={(event) => setUrl(event.target.value)} type="url" placeholder="https://mcp.example.com/mcp" autoComplete="off" required />
        </Label>
      </div>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
        Lowercase letters, digits and hyphens, at most {MCP_CONNECTION_NAME_LIMIT} characters. The URL must be HTTPS on the public internet: never this Mac, the local network, the tailnet or
        Docker.
      </p>
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-sign-in`} className="text-xs font-medium text-muted-foreground">
          Sign-in method
        </span>
        <SegmentedControl labelledBy={`${id}-sign-in`} value={signIn} onChange={setSignIn} choices={MCP_SIGN_IN_METHODS.map((value) => ({ value, label: MCP_SIGN_IN_LABELS[value] }))} />
      </div>
      {signIn === "header-token" && <TokenFields token={token} setToken={setToken} header={header} setHeader={setHeader} />}
      {signIn === "oauth" && (
        <>
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
            The factory finds where the server signs in and registers itself as a client there. For a server that doesn&apos;t register clients by itself, such as
            Google&apos;s, register the factory with it and paste its client ID (and secret, if it gave one). They are kept in the Keychain.
          </p>
          <ClientFields clientId={clientId} setClientId={setClientId} clientSecret={clientSecret} setClientSecret={setClientSecret} required={false} />
        </>
      )}
      <ErrorLine error={error} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={sending}>
          {sending ? "Adding…" : signIn === "oauth" ? "Add and connect" : "Add"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            reset();
            setOpen(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

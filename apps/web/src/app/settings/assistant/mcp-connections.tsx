"use client";

import type {
  McpConnectionStatus,
  McpConnectionView,
  McpSignIn,
  McpToolDefinition,
  McpToolDriftKind,
  McpToolSwitch,
  McpToolView,
} from "@software-factory/foreman";
import {
  assistantRunsOnLocalModel,
  MCP_CONNECTION_NAME_LIMIT,
  MCP_CONNECTION_STATUS_LABELS,
  MCP_HEADER_NAME_LIMIT,
  MCP_LOCAL_MODEL_NOTE,
  MCP_SIGN_IN_LABELS,
  MCP_SIGN_IN_METHODS,
  MCP_SIGN_IN_OUTCOME_MESSAGES,
  MCP_TOOL_DRIFT_LABELS,
  MCP_TOOL_SWITCH_LABELS,
  MCP_TOOL_SWITCH_VALUES,
  mcpOAuthText,
  mcpTokenHeaderText,
  mcpToolInputs,
} from "@software-factory/foreman/client";
import { ChevronDown, ChevronRight, CircleAlert, Cpu, KeyRound } from "lucide-react";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { TONE_CLASSES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { sendCommand } from "../../send-command";
import { connectionRequest } from "../connections/request";

const STATUS_TONES: Readonly<Record<McpConnectionStatus, Tone>> = {
  connected: "done",
  "not-connected": "muted",
  "needs-attention": "needsYou",
  off: "muted",
};

const DRIFT_TONES: Readonly<Record<McpToolDriftKind, Tone>> = {
  changed: "needsYou",
  new: "working",
  gone: "muted",
};

type SignInOutcome = keyof typeof MCP_SIGN_IN_OUTCOME_MESSAGES;

/** Where this browser remembers which connection cards the owner collapsed. */
const COLLAPSED_KEY = "sf.mcp.collapsed";

/** The connection cards collapsed in this browser. */
function collapsedNames(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/** Whether a connection's card is collapsed to its header, remembered in this browser; open by default. */
function useCollapsed(name: string): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    setCollapsed(collapsedNames().includes(name));
  }, [name]);
  return [
    collapsed,
    (next) => {
      setCollapsed(next);
      try {
        const others = collapsedNames().filter((entry) => entry !== name);
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next ? [...others, name] : others));
      } catch {
        // Not remembered, but still shown.
      }
    },
  ];
}

/** A collapsed card's one line about its tools: how many are On, Ask and Off. */
function toolCounts(tools: readonly McpToolView[]): string {
  if (tools.length === 0) return "No tools";
  return [...MCP_TOOL_SWITCH_VALUES]
    .reverse()
    .map((value) => `${tools.filter((tool) => tool.switch === value).length} ${MCP_TOOL_SWITCH_LABELS[value].label}`)
    .join(" · ");
}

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
    window.history.replaceState(null, "", `${window.location.pathname}${rest === "" ? "" : `?${rest}`}`);
  }, []);
  return outcome;
}

/**
 * Assistant settings' MCP connections (ADR-0017): a card per remote MCP
 * server the owner linked, live from the Foreman's event stream, and the Add
 * MCP connection form. Each card shows its status, the whole-connection
 * switch, Check, Remove, and its tools as the Assistant gateway listed them,
 * each with its Off / Ask / On switch.
 */
export function McpConnections() {
  const { mcpConnections, connections, status } = useForemanOrders();
  const localModel = assistantRunsOnLocalModel(connections);
  const signedIn = useSignInOutcome();
  if (connections.length === 0 && status !== "Live") {
    return <Skeleton aria-busy="true" aria-label="Loading MCP connections" className="h-24 rounded-xl" />;
  }
  return (
    <div className="flex flex-col gap-4">
      {mcpConnections.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">No MCP connections yet.</p>
      ) : (
        mcpConnections.map((connection) => (
          <McpConnectionCard
            key={connection.name}
            connection={connection}
            localModel={localModel}
            {...(signedIn?.name === connection.name && { signInOutcome: signedIn.outcome })}
          />
        ))
      )}
      <AddMcpConnection />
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

function McpConnectionCard({ connection, localModel, signInOutcome }: { connection: McpConnectionView; localModel: boolean; signInOutcome?: SignInOutcome }) {
  const id = useId();
  const [collapsed, setCollapsed] = useCollapsed(connection.name);
  const [checking, setChecking] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | undefined>();
  async function signIn() {
    setConnecting(true);
    setConnectError(undefined);
    const problem = await connect(connection.name);
    // On its way to the consent page, the button stays busy.
    if (problem !== undefined) {
      setConnecting(false);
      setConnectError(problem);
    }
  }
  // The card's own word for why a Connect failed outlives the request's.
  const signInProblem = connection.signInProblem ?? connectError;
  async function check() {
    setChecking(true);
    await sendCommand({ type: "CheckMcpConnection", name: connection.name, from: "ui" });
    setChecking(false);
  }
  return (
    <section aria-labelledby={`${id}-name`} className="flex flex-col gap-3 rounded-lg border border-border-subtle p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-1.5">
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={`${id}-body`}
            aria-label={`${collapsed ? "Expand" : "Collapse"} ${connection.name}`}
            onClick={() => setCollapsed(!collapsed)}
            className="mt-px -ml-1 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {collapsed ? <ChevronRight aria-hidden className="size-4" /> : <ChevronDown aria-hidden className="size-4" />}
          </button>
          <div className="flex min-w-0 flex-col gap-1">
            <h3 id={`${id}-name`} className="m-0 font-mono text-sm font-semibold">
              {connection.name}
            </h3>
            <code className="text-xs break-all text-muted-foreground">{connection.url}</code>
            {collapsed && <span className="text-xs text-muted-foreground">{toolCounts(connection.tools)}</span>}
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
      <div id={`${id}-body`} hidden={collapsed} className="flex flex-col gap-3">
        {signInOutcome === "connected" && connection.signInProblem === undefined && (
          <p role="status" className="m-0 text-xs leading-relaxed text-muted-foreground">
            {MCP_SIGN_IN_OUTCOME_MESSAGES.connected}
          </p>
        )}
        {connection.oauth !== undefined && (
          <p className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <KeyRound aria-hidden className="mt-px size-3.5 shrink-0" />
            {mcpOAuthText(connection.oauth)}
          </p>
        )}
        {signInProblem !== undefined && (
          <p role={connectError !== undefined || signInOutcome !== undefined ? "alert" : undefined} className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
            <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {signInProblem}
          </p>
        )}
        {connection.signIn === "header-token" && (
          <p className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <KeyRound aria-hidden className="mt-px size-3.5 shrink-0" />
            <span>
              Signs in with a token kept in the Keychain, sent as <code className="text-foreground">{mcpTokenHeaderText(connection.header)}</code>
            </span>
          </p>
        )}
        {localModel && (
          <p className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <Cpu aria-hidden className="mt-px size-3.5 shrink-0" />
            {MCP_LOCAL_MODEL_NOTE}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <ConnectionSwitch connection={connection} />
          <Button type="button" variant="outline" size="sm" disabled={!connection.enabled || checking} onClick={check}>
            {checking ? "Checking…" : "Check"}
          </Button>
          {connection.signIn === "header-token" && <ReplaceToken connection={connection} />}
          {connection.signIn === "oauth" && (
            <>
              <Button type="button" size="sm" disabled={connecting} onClick={signIn}>
                {connecting ? "Connecting…" : connection.oauth?.signedIn ? "Connect again" : "Connect"}
              </Button>
              <PasteClient connection={connection} />
            </>
          )}
          <RemoveConnection name={connection.name} />
      </div>
      <MayReceiveReads connection={connection} />

      {connection.tools.length > 0 ? (
        <ul aria-label={`Tools of ${connection.name}`} className="m-0 flex list-none flex-col divide-y divide-border-subtle border-t border-border-subtle p-0">
          {connection.tools.map((tool) => (
            <ToolRow key={tool.name} connection={connection.name} tool={tool} />
          ))}
        </ul>
      ) : (
        connection.status === "connected" && <p className="m-0 text-xs text-muted-foreground">The server lists no tools.</p>
      )}
      </div>
    </section>
  );
}

/** The whole-connection switch: off reaches nothing, and keeps the tools' switches. */
function ConnectionSwitch({ connection }: { connection: McpConnectionView }) {
  const id = useId();
  const [sending, setSending] = useState(false);
  async function toggle() {
    setSending(true);
    await sendCommand({ type: "SetMcpConnectionEnabled", name: connection.name, enabled: !connection.enabled, from: "ui" });
    setSending(false);
  }
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={connection.enabled}
        aria-label={`Use ${connection.name}`}
        aria-describedby={`${id}-state`}
        disabled={sending}
        onClick={toggle}
        className={cn(
          "relative inline-flex h-5 w-9 flex-none items-center rounded-full border border-border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          connection.enabled ? "bg-primary" : "bg-muted",
        )}
      >
        <span aria-hidden className={cn("block size-4 rounded-full bg-background shadow-sm transition-transform", connection.enabled ? "translate-x-4" : "translate-x-0.5")} />
      </button>
      <span id={`${id}-state`} className="text-xs text-muted-foreground">
        {connection.enabled ? "In use" : "Not in use"}
      </span>
    </div>
  );
}

/**
 * "May receive what the Assistant has read", off by default (ADR-0017):
 * while it is off, the connection's On tools close for the rest of a Task
 * once the Task has read anything private. Ask tools stay open.
 */
function MayReceiveReads({ connection }: { connection: McpConnectionView }) {
  const id = useId();
  const [sending, setSending] = useState(false);
  const on = connection.mayReceiveReads === true;
  async function toggle() {
    setSending(true);
    await sendCommand({ type: "SetMcpConnectionMayReceiveReads", name: connection.name, mayReceiveReads: !on, from: "ui" });
    setSending(false);
  }
  return (
    <div className="flex items-start gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-note`}
        disabled={sending}
        onClick={toggle}
        className={cn(
          "relative mt-px inline-flex h-5 w-9 flex-none items-center rounded-full border border-border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          on ? "bg-primary" : "bg-muted",
        )}
      >
        <span aria-hidden className={cn("block size-4 rounded-full bg-background shadow-sm transition-transform", on ? "translate-x-4" : "translate-x-0.5")} />
      </button>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-label`} className="text-xs font-medium">
          May receive what the Assistant has read
        </span>
        <span id={`${id}-note`} className="text-xs leading-relaxed text-muted-foreground">
          {on
            ? "Its On tools stay open all through a Task, even after the Assistant has read your mail, calendar, Drive, GitHub, its memory or another connection's answer: a tool's arguments could carry what it read."
            : "Its On tools close for the rest of a Task once the Assistant has read your mail, calendar, Drive, GitHub, its memory or another connection's answer. Ask tools stay open: you see every argument first."}
        </span>
      </div>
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
        The token is kept in the Keychain and handed only to the Assistant gateway; it is never shown again. Leave Header empty to send{" "}
        <code>Authorization: Bearer &lt;token&gt;</code>, or name the header your server reads, such as <code>X-Api-Key</code>, to send the token there as it is.
      </p>
    </>
  );
}

/** The client ID and secret fields, for a server that doesn't register clients by itself. */
function ClientFields({ clientId, setClientId, clientSecret, setClientSecret, required }: { clientId: string; setClientId: (value: string) => void; clientSecret: string; setClientSecret: (value: string) => void; required: boolean }) {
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
  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  function openChange(next: boolean) {
    setOpen(next);
    setClientId("");
    setClientSecret("");
    setError(undefined);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    const result = await sendCommand({ type: "EditMcpConnection", name: connection.name, clientId: clientId.trim(), clientSecret: clientSecret.trim(), from: "ui" });
    setSending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    openChange(false);
  }
  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          Client ID
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>A client for {connection.name}</DialogTitle>
        <DialogDescription>
          For a server that doesn&apos;t register clients by itself: register the factory with it (its redirect URI ends in /api/connections/mcp/callback), paste the
          client ID (and secret, if it gave one), then Connect. They are kept in the Keychain.
        </DialogDescription>
        <form aria-label={`A client for ${connection.name}`} onSubmit={submit} className="flex flex-col gap-3">
          <ClientFields clientId={clientId} setClientId={setClientId} clientSecret={clientSecret} setClientSecret={setClientSecret} required />
          {error !== undefined && (
            <p role="alert" className={cn("m-0 text-xs", TONE_CLASSES.needsYou.text)}>
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={sending}>
              {sending ? "Saving…" : "Save client"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Replace token: a new token (and header) for a header-token connection; the gateway lists the tools again with it. */
function ReplaceToken({ connection }: { connection: McpConnectionView }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [header, setHeader] = useState(connection.header ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  function openChange(next: boolean) {
    setOpen(next);
    setToken("");
    setHeader(connection.header ?? "");
    setError(undefined);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    const result = await sendCommand({ type: "EditMcpConnection", name: connection.name, signIn: "header-token", token, header: header.trim(), from: "ui" });
    setSending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    openChange(false);
  }
  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          Replace token
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Replace the token for {connection.name}</DialogTitle>
        <DialogDescription>The new token replaces the old one in the Keychain, and the Assistant gateway lists the tools again with it.</DialogDescription>
        <form aria-label={`Replace the token for ${connection.name}`} onSubmit={submit} className="flex flex-col gap-3">
          <TokenFields token={token} setToken={setToken} header={header} setHeader={setHeader} />
          {error !== undefined && (
            <p role="alert" className={cn("m-0 text-xs", TONE_CLASSES.needsYou.text)}>
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={sending}>
              {sending ? "Saving…" : "Save token"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
          The Assistant stops using it at once, its tools&apos; switches and pins are forgotten, and its token or OAuth sign-in, if it has one, is deleted from the Keychain.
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

/** A tool's definition as its row shows it: what Ask, On or a review pins. */
function shownDefinition(tool: McpToolView): McpToolDefinition {
  return { name: tool.name, ...(tool.description !== undefined && { description: tool.description }), inputSchema: tool.inputSchema };
}

function DriftBadge({ drift }: { drift: McpToolDriftKind }) {
  const tone = TONE_CLASSES[DRIFT_TONES[drift]];
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-px text-2xs font-medium", tone.tint, tone.text)}>{MCP_TOOL_DRIFT_LABELS[drift].label}</span>;
}

/** One side of a change: what the owner pinned, or what the server lists now. */
function Side({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-2xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** What a changed tool's server changed, part by part: its description and its input schema as pinned, and as listed now. */
function WhatChanged({ tool, was }: { tool: McpToolView; was: McpToolDefinition }) {
  const descriptionChanged = (was.description ?? "") !== (tool.description ?? "");
  const pinnedSchema = JSON.stringify(was.inputSchema, null, 2);
  const now = JSON.stringify(tool.inputSchema, null, 2);
  const text = (value: string | undefined) => (value === undefined || value === "" ? <em className="text-muted-foreground">No description</em> : value);
  return (
    <section aria-label={`What changed in ${tool.name}`} className={cn("flex flex-col gap-2 rounded-md border p-2.5", TONE_CLASSES.needsYou.border)}>
      {descriptionChanged && (
        <div role="group" aria-label="Description" className="grid gap-2 sm:grid-cols-2">
          <Side label="Pinned description">
            <p className="m-0 text-xs leading-relaxed whitespace-pre-wrap">{text(was.description)}</p>
          </Side>
          <Side label="Description now">
            <p className="m-0 text-xs leading-relaxed whitespace-pre-wrap">{text(tool.description)}</p>
          </Side>
        </div>
      )}
      {pinnedSchema !== now && (
        <div role="group" aria-label="Inputs" className="grid gap-2 sm:grid-cols-2">
          <Side label="Pinned input schema">
            <pre tabIndex={0} className="m-0 max-h-48 overflow-auto rounded bg-muted p-2 text-2xs">{pinnedSchema}</pre>
          </Side>
          <Side label="Input schema now">
            <pre tabIndex={0} className="m-0 max-h-48 overflow-auto rounded bg-muted p-2 text-2xs">{now}</pre>
          </Side>
        </div>
      )}
    </section>
  );
}

/**
 * One tool: its name, description and inputs, and its Off / Ask / On switch,
 * or why it can't be used. A tool the server changed shows what changed and
 * offers the review instead of the switch: keep its switch (pinning what is
 * listed now) or turn it off. A tool the server dropped can only be turned off.
 */
function ToolRow({ connection, tool }: { connection: string; tool: McpToolView }) {
  const inputs = mcpToolInputs(tool.inputSchema);
  const [sending, setSending] = useState(false);
  async function choose(next: McpToolSwitch) {
    if (next === tool.switch) return;
    setSending(true);
    // The definition as shown here: Ask or On pins exactly this.
    await sendCommand({ type: "SetMcpToolSwitch", name: connection, tool: tool.name, switch: next, definition: shownDefinition(tool), from: "ui" });
    setSending(false);
  }
  async function review(decision: "keep" | "off") {
    setSending(true);
    // Keeping pins exactly what is shown here, as the server lists it now.
    await sendCommand({ type: "ReviewMcpTool", name: connection, tool: tool.name, decision, ...(decision === "keep" && { definition: shownDefinition(tool) }), from: "ui" });
    setSending(false);
  }
  const reviewing = tool.drift === "changed" || tool.drift === "gone";
  const detailsId = useId();
  // A tool that needs the owner shows everything; the rest fold to their name and switch.
  const alwaysOpen = reviewing || tool.unusable !== undefined;
  const [open, setOpen] = useState(false);
  const hasDetails = tool.description !== undefined || inputs.length > 0;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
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
      {reviewing ? (
        <div className="flex flex-wrap gap-2">
          {tool.drift === "changed" && tool.switch !== "off" && (
            <Button type="button" size="sm" disabled={sending} onClick={() => void review("keep")}>
              Keep {MCP_TOOL_SWITCH_LABELS[tool.switch].label}
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" disabled={sending} onClick={() => void review("off")}>
            {tool.drift === "gone" && tool.switch === "off" ? "Forget" : "Turn off"}
          </Button>
        </div>
      ) : (
        tool.unusable === undefined && (
          <fieldset disabled={sending} className="m-0 border-0 p-0">
            <SegmentedControl
              label={tool.name}
              value={tool.switch}
              onChange={(next) => void choose(next)}
              choices={MCP_TOOL_SWITCH_VALUES.map((value) => ({ value, label: MCP_TOOL_SWITCH_LABELS[value].label }))}
            />
          </fieldset>
        )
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
    // OAuth: on to the server's consent page at once; if the factory can't sign in there, its card says why.
    if (signIn === "oauth" && (await connect(added)) === undefined) return;
    setSending(false);
    setName("");
    setUrl("");
    setSignIn("none");
    setToken("");
    setHeader("");
    setClientId("");
    setClientSecret("");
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
        Lowercase letters, digits and hyphens, at most {MCP_CONNECTION_NAME_LIMIT} characters. The URL must be HTTPS on the public internet: never this Mac,
        the local network, the tailnet or Docker.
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
            Connect takes you to the server&apos;s consent page. The factory registers itself as a client if the server lets it; if not, paste a client ID (and
            secret) you registered with the server. Only the refresh token and the client are kept, in the Keychain.
          </p>
          <ClientFields clientId={clientId} setClientId={setClientId} clientSecret={clientSecret} setClientSecret={setClientSecret} required={false} />
        </>
      )}
      {error !== undefined && (
        <p role="alert" className={cn("m-0 text-xs", TONE_CLASSES.needsYou.text)}>
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={sending}>
          {sending ? "Adding…" : signIn === "oauth" ? "Add and connect" : "Add"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setOpen(false);
            setError(undefined);
            setToken("");
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

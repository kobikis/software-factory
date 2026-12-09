"use client";

import type { AgentMode, RunningAgentMode, Settings } from "@software-factory/foreman";
import {
  AGENT_MODE_HINTS,
  AGENT_MODE_LABELS,
  AGENT_MODE_LINES,
  AGENT_MODES,
  agentModeNotice,
  agentModeSourceLabel,
  agentModeSummary,
  DEFAULT_SANDBOX_IMAGE,
} from "@software-factory/foreman/client";
import { Check, CircleAlert, CircleCheck, CircleHelp, CircleX, FlaskConical, RotateCw } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ForTestingFold } from "@/components/ui/for-testing-fold";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { showToast } from "@/lib/show-toast";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { connectionRequest } from "./connections/request";
import { SettingsSection } from "./settings-section";

/** One thing real agents need, as the server checked it (apps/web/src/server/agent-mode-changes.ts). */
interface Prerequisite {
  readonly id: "docker" | "image" | "claude";
  readonly ok: boolean;
  readonly message: string;
}

interface CheckFields {
  readonly ready: boolean;
  readonly prerequisites: readonly Prerequisite[];
}

/** What the section needs from the server besides the live Settings (apps/web/src/server/agent-mode-connection.ts). */
export interface AgentsSectionProps {
  readonly running: RunningAgentMode;
  readonly underService: boolean;
}

/** What real agents need, in the order the confirmation lists them; `gh` is the one the factory can't check from here. */
const NEEDS: readonly { readonly id: Prerequisite["id"] | "gh"; readonly need: string }[] = [
  { id: "docker", need: "Docker running" },
  { id: "image", need: "The sandbox image built (make image)" },
  { id: "claude", need: "A Claude API key, on the Claude for the factory card or in the env file" },
  { id: "gh", need: "gh signed in to GitHub" },
];

/**
 * Factory settings → Agents (README "Agents"): pretend or real agents, and the
 * sandbox image real agents run in, saved like the other Settings and used
 * from the next start. The env file wins: a value it sets is read-only here.
 * Switching to real agents asks first, checking Docker, the image and a
 * Claude credential, and saves only when they pass or the owner saves
 * anyway. While the running mode isn't the saved one, it says a restart is
 * needed, with Restart now under the always-on service.
 */
export function AgentsSection({ running, underService }: AgentsSectionProps) {
  const { settings, status } = useForemanOrders();
  return (
    <SettingsSection
      id="agents"
      title="Agents"
      description="Pretend agents or real ones, and the sandbox image real agents run in. Changes take effect after a restart."
    >
      {settings ? (
        <AgentsForm settings={settings} running={running} underService={underService} />
      ) : status === "Live" ? (
        <p className="m-0 text-sm text-muted-foreground">No Settings.</p>
      ) : (
        <Skeleton aria-hidden className="h-40 rounded-xl" />
      )}
    </SettingsSection>
  );
}

/** The section's form, once the Settings are in: exported for its render test. */
export function AgentsForm({ settings, running, underService }: AgentsSectionProps & { settings: Settings }) {
  const id = useId();
  const modeFromEnv = running.sources.mode === "env";
  const imageFromEnv = running.sources.sandboxImage === "env";
  const [mode, setMode] = useState<AgentMode>(modeFromEnv ? running.mode : settings.agentMode);
  const [image, setImage] = useState(imageFromEnv ? running.sandboxImage : settings.sandboxImage);
  const [base, setBase] = useState({ mode: settings.agentMode, image: settings.sandboxImage });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | undefined>();
  const [confirming, setConfirming] = useState(false);

  // A change saved elsewhere (another tab) moves the fields only while the owner hasn't edited them.
  useEffect(() => {
    if (base.mode === settings.agentMode && base.image === settings.sandboxImage) return;
    if (!modeFromEnv && mode === base.mode) setMode(settings.agentMode);
    if (!imageFromEnv && image === base.image) setImage(settings.sandboxImage);
    setBase({ mode: settings.agentMode, image: settings.sandboxImage });
  }, [settings.agentMode, settings.sandboxImage, base, mode, image, modeFromEnv, imageFromEnv]);

  const change = {
    ...(!modeFromEnv && mode !== settings.agentMode && { agentMode: mode }),
    ...(!imageFromEnv && image.trim() !== settings.sandboxImage && { sandboxImage: image.trim() }),
  };
  const unsaved = Object.keys(change).length > 0;
  const notice = agentModeNotice({ running, saved: settings, underService });
  const summary = agentModeSummary({ running, saved: settings });

  async function save(override = false): Promise<boolean> {
    setSending(true);
    setError(undefined);
    setSaved(undefined);
    const answer = await connectionRequest("PUT", "/api/agent-mode", { ...change, ...(override && { override: true }) });
    setSending(false);
    if (!answer.ok) {
      setError(answer.error);
      return false;
    }
    setSaved(answer.message ?? "Saved.");
    showToast({ kind: "success", title: "Agent settings saved", description: answer.message ?? "Saved." });
    return true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!unsaved) return;
    // Switching to real agents spends real money: ask, and check what it needs, first.
    if (change.agentMode === "real") {
      setConfirming(true);
      return;
    }
    await save();
  }

  const source = (fromEnv: boolean, value: string, fallback: string, runningSource: string) =>
    agentModeSourceLabel(fromEnv ? "env" : value === fallback && runningSource !== "settings" ? "default" : "settings");

  return (
    <form onSubmit={submit} aria-label="Agents" className="flex flex-col gap-4">
      {notice !== undefined && <AgentsNotice notice={notice} />}

      <div role="group" aria-labelledby={`${id}-mode-label`} aria-describedby={`${id}-mode-source`} className="flex min-w-0 flex-col gap-2">
        <p id={`${id}-mode-label`} className="m-0 flex items-center gap-2 text-sm font-medium">
          Agent mode
          <SourceBadge id={`${id}-mode-source`} label={source(modeFromEnv, settings.agentMode, "pretend", running.sources.mode)} />
        </p>
        <p className="m-0 text-sm">{summary.line}</p>
        {summary.pretendNotice !== undefined && (
          <p role="note" aria-label="Pretend agents" className={cn("m-0 flex items-center gap-2 rounded-lg border px-3 py-2 text-sm", TONE_CLASSES.needsYou.border, TONE_CLASSES.needsYou.tint)}>
            <FlaskConical aria-hidden className={cn("size-3.5 shrink-0", TONE_CLASSES.needsYou.text)} />
            {summary.pretendNotice}
          </p>
        )}
        {modeFromEnv && (
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
            Set in the env file (<code className="font-mono">FACTORY_AGENT_RUNNER</code>). Change it there, or remove it to choose here.
          </p>
        )}
        <ForTestingFold open={summary.testingOpen}>
          <fieldset disabled={modeFromEnv} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="sr-only">Agent mode</legend>
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">{AGENT_MODE_LINES.pretend}.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {AGENT_MODES.map((candidate) => (
                <label
                  key={candidate}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background p-3 text-sm has-checked:border-primary has-checked:bg-primary/10 has-disabled:cursor-not-allowed has-disabled:opacity-70 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
                >
                  <input
                    type="radio"
                    name={`${id}-mode`}
                    value={candidate}
                    checked={mode === candidate}
                    onChange={() => {
                      setMode(candidate);
                      setSaved(undefined);
                      setError(undefined);
                    }}
                    className="mt-0.5 size-4 accent-primary"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">{AGENT_MODE_LABELS[candidate]}</span>
                    <span className="text-xs text-muted-foreground">{AGENT_MODE_HINTS[candidate]}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </ForTestingFold>
      </div>

      <div className="flex max-w-[480px] flex-col gap-1.5">
        <Label>
          <span className="flex items-center gap-2">
            Sandbox image
            <SourceBadge label={source(imageFromEnv, settings.sandboxImage, DEFAULT_SANDBOX_IMAGE, running.sources.sandboxImage)} />
          </span>
          <Input
            value={image}
            disabled={imageFromEnv}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
            aria-describedby={`${id}-image-hint`}
            onChange={(event) => {
              setImage(event.target.value);
              setSaved(undefined);
              setError(undefined);
            }}
          />
        </Label>
        <p id={`${id}-image-hint`} className="m-0 text-xs leading-relaxed text-muted-foreground">
          {imageFromEnv ? (
            <>
              Set in the env file (<code className="font-mono">FACTORY_SANDBOX_IMAGE</code>). Change it there, or remove it to choose here.
            </>
          ) : (
            <>
              The Docker image real agents&apos; Runs use, from the next start. Build the factory&apos;s own with <code className="font-mono">make image</code>.
            </>
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" variant="outline" disabled={sending || !unsaved || (modeFromEnv && imageFromEnv)}>
          {sending ? "Saving…" : "Save agent settings"}
        </Button>
        {error !== undefined ? (
          <p role="alert" className="m-0 flex items-center gap-1.5 text-sm text-failed">
            <CircleAlert aria-hidden className="size-4 shrink-0" />
            {error}
          </p>
        ) : saved !== undefined ? (
          <p role="status" className="m-0 flex items-center gap-1.5 text-sm text-done">
            <Check aria-hidden className="size-4 shrink-0" />
            {saved}
          </p>
        ) : (
          unsaved && <p className="m-0 text-sm text-muted-foreground">Unsaved changes.</p>
        )}
      </div>

      <SwitchToRealDialog
        open={confirming}
        sandboxImage={change.sandboxImage}
        onOpenChange={setConfirming}
        onSave={async (override) => {
          if (await save(override)) setConfirming(false);
        }}
        saving={sending}
        error={confirming ? error : undefined}
      />
    </form>
  );
}

function SourceBadge({ id, label }: { id?: string; label: string }) {
  return (
    <Badge id={id} variant="outline" className="font-normal text-muted-foreground">
      {label}
    </Badge>
  );
}

/** A restart is needed (with Restart now under the service), or this is a dev run, which is always pretend. */
function AgentsNotice({ notice }: { notice: NonNullable<ReturnType<typeof agentModeNotice>> }) {
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function restart() {
    setRestarting(true);
    setError(undefined);
    const answer = await connectionRequest("POST", "/api/factory/restart", {});
    if (!answer.ok) {
      setRestarting(false);
      setError(answer.error);
      return;
    }
    showToast({ kind: "info", title: "Restarting the factory", description: answer.message ?? "The factory is back in about 10 seconds." });
  }

  const tone = notice.kind === "restart" ? TONE_CLASSES.needsYou : TONE_CLASSES.muted;
  return (
    <div role="status" aria-label={notice.kind === "restart" ? "Restart needed" : "Dev run"} className={cn("flex flex-col gap-2 rounded-lg border p-3", tone.border, tone.tint)}>
      <p className={cn("m-0 flex items-center gap-2 text-sm font-medium", notice.kind === "restart" && tone.text)}>
        {notice.kind === "restart" ? <RotateCw aria-hidden className="size-3.5 shrink-0" /> : <CircleHelp aria-hidden className="size-3.5 shrink-0" />}
        {notice.title}
      </p>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">{notice.text}</p>
      {notice.restartNow && (
        <div>
          <Button type="button" size="sm" disabled={restarting} onClick={restart}>
            {restarting ? "Restarting…" : "Restart now"}
          </Button>
        </div>
      )}
      {error !== undefined && (
        <p role="alert" className="m-0 text-xs leading-relaxed text-failed">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The confirmation before switching to real agents: what they need, each
 * checked where the factory can (Docker, the image, a Claude credential).
 * Switching needs every check to pass; Save anyway is the owner's override.
 */
function SwitchToRealDialog({
  open,
  sandboxImage,
  onOpenChange,
  onSave,
  saving,
  error,
}: {
  open: boolean;
  sandboxImage: string | undefined;
  onOpenChange: (open: boolean) => void;
  onSave: (override: boolean) => Promise<void>;
  saving: boolean;
  error: string | undefined;
}) {
  const [checked, setChecked] = useState<CheckFields | undefined>();
  const [checkError, setCheckError] = useState<string | undefined>();
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setChecked(undefined);
    setCheckError(undefined);
    setChecking(true);
    void connectionRequest<CheckFields>("POST", "/api/agent-mode/check", sandboxImage === undefined ? {} : { sandboxImage }).then((answer) => {
      if (!current) return;
      setChecking(false);
      if (!answer.ok) setCheckError(answer.error);
      else setChecked({ ready: answer.ready === true, prerequisites: answer.prerequisites ?? [] });
    });
    return () => {
      current = false;
    };
  }, [open, sandboxImage]);

  const ready = checked?.ready === true;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>Switch to real agents?</DialogTitle>
        <DialogDescription>
          Real agents run Claude Code in Docker and spend real money on the Claude API, up to each Run&apos;s budget. They start after the factory restarts,
          and they need:
        </DialogDescription>
        <ul aria-label="What real agents need" className="m-0 flex list-none flex-col gap-2 p-0">
          {NEEDS.map(({ id, need }) => {
            const result = id === "gh" ? undefined : checked?.prerequisites.find((prerequisite) => prerequisite.id === id);
            const state = id === "gh" ? "unchecked" : result === undefined ? "checking" : result.ok ? "ok" : "missing";
            return (
              <li key={id} className="flex items-start gap-2.5 text-sm">
                {state === "ok" ? (
                  <CircleCheck aria-hidden className={cn("mt-0.5 size-4 shrink-0", TONE_CLASSES.done.text)} />
                ) : state === "missing" ? (
                  <CircleX aria-hidden className={cn("mt-0.5 size-4 shrink-0", TONE_CLASSES.failed.text)} />
                ) : (
                  <CircleHelp aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="flex flex-col gap-0.5">
                  <span className="font-medium">{need}</span>
                  <span className={cn("text-xs leading-relaxed", state === "missing" ? TONE_CLASSES.failed.text : "text-muted-foreground")}>
                    {id === "gh" ? (
                      <>
                        Not checked here: run <code className="font-mono">gh auth status</code> in a terminal.
                      </>
                    ) : state === "checking" ? (
                      checking ? "Checking…" : "Not checked."
                    ) : (
                      result!.message
                    )}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
        {checked !== undefined && !ready && (
          <p role="alert" className="m-0 text-sm text-failed">
            Real agents aren&apos;t ready. Fix what&apos;s missing, or save anyway and fix it before the restart.
          </p>
        )}
        {(checkError ?? error) !== undefined && (
          <p role="alert" className="m-0 text-sm text-failed">
            {checkError ?? error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {checked !== undefined && !ready && (
            <Button type="button" variant="outline" disabled={saving} onClick={() => void onSave(true)}>
              Save anyway
            </Button>
          )}
          <Button type="button" disabled={!ready || saving} onClick={() => void onSave(false)}>
            {saving ? "Saving…" : "Switch to real agents"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

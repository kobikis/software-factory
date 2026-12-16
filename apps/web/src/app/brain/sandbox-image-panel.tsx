"use client";

import type { SandboxImageView } from "@software-factory/foreman";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Eyebrow } from "@/components/eyebrow";
import { Button } from "@/components/ui/button";
import { useForemanOrders } from "@/hooks/use-foreman";
import { TONE_CLASSES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { sendCommand } from "../send-command";

/** Each state's words and colour, said in words too so colour is never the only cue. */
const STATES: Readonly<Record<SandboxImageView["state"], { readonly label: string; readonly tone: Tone }>> = {
  own: { label: "Built", tone: "done" },
  base: { label: "Base image", tone: "muted" },
  override: { label: "Base image by your choice", tone: "needsYou" },
  building: { label: "Building…", tone: "working" },
  failed: { label: "Failed", tone: "failed" },
  oldForm: { label: "Needs converting", tone: "needsYou" },
  unreadable: { label: "Can't read its Dockerfile", tone: "failed" },
  unchecked: { label: "Not looked at yet", tone: "muted" },
  forced: { label: "FACTORY_SANDBOX_IMAGE", tone: "needsYou" },
};

/** What the Image row names: the repo's own tag, or the base image, by default or by the owner's choice. */
function imageWords(view: SandboxImageView): string | undefined {
  if (view.state === "base") return "base image";
  if (view.state === "override") return "base image: override";
  return undefined;
}

/** Where the image's last build log is served, as plain text. */
export function buildLogHref(view: Pick<SandboxImageView, "targetRepo" | "log">): string | undefined {
  if (view.log === "repo") return `/api/sandbox-images/log?repo=${encodeURIComponent(view.targetRepo)}`;
  if (view.log === "base") return "/api/sandbox-images/log";
  return undefined;
}

/**
 * The Target Repo page's sandbox image (ADR-0018): the image its Runs start
 * in, when it was built, its last build log, and Rebuild. It reads the image
 * again whenever the Foreman says it changed, so it follows a build live.
 */
export function SandboxImagePanel({ initial }: { initial: SandboxImageView }) {
  const [view, setView] = useState(initial);
  const [sending, setSending] = useState(false);
  const { sandboxImageChanged } = useForemanOrders();
  const { targetRepo } = initial;

  useEffect(() => {
    if (sandboxImageChanged === undefined) return;
    if (sandboxImageChanged.targetRepo !== undefined && sandboxImageChanged.targetRepo !== targetRepo) return;
    let current = true;
    void fetch(`/api/sandbox-images?repo=${encodeURIComponent(targetRepo)}`)
      .then(async (response) => (response.ok ? ((await response.json()) as SandboxImageView) : undefined))
      .then((fresh) => {
        if (current && fresh !== undefined) setView(fresh);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [sandboxImageChanged, targetRepo]);

  async function rebuild() {
    setSending(true);
    try {
      await sendCommand({ type: "RebuildSandboxImage", targetRepo, from: "ui" });
    } finally {
      setSending(false);
    }
  }

  const state = STATES[view.state];
  const words = imageWords(view);
  const log = buildLogHref(view);
  return (
    <section aria-labelledby="sandbox-image-heading" data-testid="sandbox-image" className="flex flex-col gap-2.5">
      <Eyebrow id="sandbox-image-heading">Sandbox image</Eyebrow>
      <div className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span data-testid="sandbox-image-state" className={cn("rounded-full px-2 py-0.5 text-xs font-medium", TONE_CLASSES[state.tone].tint, TONE_CLASSES[state.tone].text)}>
            {state.label}
          </span>
          <p data-testid="sandbox-image-summary" className="m-0 text-sm text-muted-foreground">
            {view.summary}
          </p>
        </div>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Image</dt>
          <dd data-testid="sandbox-image-tag" className="m-0 min-w-0 break-all">
            {words !== undefined && <span className="font-medium">{words}</span>}
            {words !== undefined && view.image !== undefined && " "}
            {view.image !== undefined ? <code className="font-mono text-xs">{view.image}</code> : words === undefined && <span className="text-muted-foreground">None yet</span>}
          </dd>
          <dt className="text-muted-foreground">Built</dt>
          <dd data-testid="sandbox-image-built-at" className="m-0">
            {view.builtAt !== undefined ? (
              <time dateTime={view.builtAt} suppressHydrationWarning>
                {new Date(view.builtAt).toLocaleString()}
              </time>
            ) : (
              <span className="text-muted-foreground">Not known</span>
            )}
          </dd>
          <dt className="text-muted-foreground">Build log</dt>
          <dd className="m-0">
            {log !== undefined ? (
              <a href={log} target="_blank" rel="noreferrer" className="text-link underline underline-offset-2">
                {view.log === "base" ? "The base image's last build log" : "Last build log"}
              </a>
            ) : (
              <span className="text-muted-foreground">None kept yet</span>
            )}
          </dd>
        </dl>
        {view.state !== "base" && view.state !== "forced" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button type="button" variant="outline" size="sm" onClick={rebuild} disabled={sending || !view.canRebuild}>
              <RefreshCw aria-hidden className={cn("size-3.5", view.state === "building" && "animate-spin")} />
              {view.state === "building" ? "Building…" : "Rebuild"}
            </Button>
            <p className="m-0 text-xs text-muted-foreground">Builds its image again now, from its .sandcastle/Dockerfile on its default branch, without Docker&apos;s cache.</p>
          </div>
        )}
      </div>
    </section>
  );
}

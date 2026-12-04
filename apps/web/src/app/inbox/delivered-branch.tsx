"use client";

import type { DeliveredBranch } from "@software-factory/foreman";
import { changeSize, deliveredBranchText } from "@software-factory/foreman/client";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { showToast } from "@/lib/show-toast";
import { InboxWords } from "../inbox-words";

/**
 * A Delivered branch: where it is in the owner's folder, the exact command
 * that merges it with a Copy button, its diff stat, and the patch (cut short
 * at a bound).
 */
export function Delivered({ delivered }: { delivered: DeliveredBranch }) {
  const size = changeSize(delivered.stat);
  return (
    <div className="flex flex-col gap-3" data-testid="delivered-branch">
      <p className="m-0 text-muted-foreground">
        <InboxWords text={deliveredBranchText(delivered)} />
      </p>
      <MergeCommand command={delivered.mergeCommand} folder={delivered.folder} />
      <div className="rounded-xl border border-border-subtle bg-card">
        <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-2.5 text-xs text-muted-foreground">
          <span>Diff stat</span>
          {size && (
            <span>
              {size.files} {size.files === 1 ? "file" : "files"} · <span className="text-done">+{size.insertions}</span>{" "}
              <span className="text-failed">−{size.deletions}</span>
            </span>
          )}
        </div>
        <pre className="m-0 overflow-x-auto px-4 py-3 font-mono text-xs whitespace-pre text-foreground" data-testid="delivered-stat">
          {delivered.stat === "" ? "No changes." : delivered.stat}
        </pre>
      </div>
      {delivered.patch !== "" && (
        <details className="rounded-xl border border-border-subtle bg-card">
          <summary className="cursor-pointer px-4 py-2.5 text-xs text-muted-foreground">
            Patch{delivered.patchTruncated ? " (cut short)" : ""}
          </summary>
          <pre className="m-0 max-h-[480px] overflow-auto border-t border-border-subtle px-4 py-3 font-mono text-xs whitespace-pre" data-testid="delivered-patch">
            {delivered.patch}
          </pre>
        </details>
      )}
    </div>
  );
}

/** The `cd … && git merge …` line the owner runs, with a button that copies the exact merge command. */
function MergeCommand({ command, folder }: { command: string; folder: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast({ kind: "error", title: "Couldn't copy the command", description: "Select it and copy it yourself." });
    }
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-background px-4 py-3 font-mono text-[12.5px]">
      <code className="min-w-0 break-all" title={`Run in ${folder}`} data-testid="merge-command">
        {command}
      </code>
      <Button type="button" variant="secondary" size="sm" onClick={copy} aria-label="Copy the git merge command" className="shrink-0 font-sans">
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </Button>
    </div>
  );
}

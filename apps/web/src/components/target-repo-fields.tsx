"use client";

import type { TargetRepoChoice } from "@software-factory/foreman";
import { CircleAlert, Check, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/** How long a field waits after the owner stops typing before it asks what the Target Repo resolves to. */
const PREVIEW_DELAY_MS = 300;

/**
 * What the typed Target Repo resolves to, asked of the Foreman
 * (`GET /api/target-repo`) once the owner pauses typing: undefined while
 * there is nothing to show.
 */
function useTargetRepoPreview(input: string, enabled: boolean): TargetRepoChoice | undefined {
  const [preview, setPreview] = useState<{ input: string; choice: TargetRepoChoice } | undefined>(undefined);
  useEffect(() => {
    const typed = input.trim();
    if (!enabled || typed === "") return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/target-repo?${new URLSearchParams({ input: typed })}`);
        const choice = (await response.json()) as TargetRepoChoice;
        if (current) setPreview({ input: typed, choice });
      } catch {
        // No preview: starting the Order still says what's wrong.
      }
    }, PREVIEW_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [input, enabled]);
  return preview !== undefined && preview.input === input.trim() ? preview.choice : undefined;
}

/**
 * An Order's Target Repos as fields: "Target Repo" first, as it always was,
 * and "Add a Target Repo" for each further repo of a multi-repo Order, each
 * removable. With `preview`, each field says what it resolves to.
 */
export function TargetRepoFields({
  repos,
  onChange,
  preview = false,
  required = false,
  labelClassName,
  inputClassName,
}: {
  repos: readonly string[];
  onChange: (repos: string[]) => void;
  preview?: boolean;
  /** The first field must be filled in. */
  required?: boolean;
  labelClassName?: string;
  inputClassName?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {repos.map((repo, index) => (
        <TargetRepoField
          // The fields are the list itself: a removed one takes its value with it.
          key={index}
          index={index}
          value={repo}
          preview={preview}
          required={required && index === 0}
          labelClassName={labelClassName}
          inputClassName={inputClassName}
          onChange={(value) => onChange(repos.map((other, at) => (at === index ? value : other)))}
          onRemove={index === 0 ? undefined : () => onChange(repos.filter((_, at) => at !== index))}
        />
      ))}
      <Button type="button" variant="ghost" size="xs" className="self-start text-muted-foreground" onClick={() => onChange([...repos, ""])}>
        <Plus aria-hidden />
        Add a Target Repo
      </Button>
    </div>
  );
}

function TargetRepoField({
  index,
  value,
  preview,
  required,
  labelClassName,
  inputClassName,
  onChange,
  onRemove,
}: {
  index: number;
  value: string;
  preview: boolean;
  required: boolean;
  labelClassName: string | undefined;
  inputClassName: string | undefined;
  onChange: (value: string) => void;
  onRemove: (() => void) | undefined;
}) {
  const choice = useTargetRepoPreview(value, preview);
  const label = index === 0 ? "Target Repo" : `Target Repo ${index + 1}`;
  // The first field's preview keeps the id and test id it had before Orders had several repos.
  const previewId = index === 0 ? "target-repo-preview" : `target-repo-preview-${index + 1}`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-end gap-2">
        <Label className={cn("min-w-0 grow", labelClassName)}>
          {label}
          <Input
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder="owner/name or ~/path/to/repo"
            autoComplete="off"
            spellCheck={false}
            required={required}
            {...(preview && { "aria-describedby": previewId })}
            className={cn("font-mono", inputClassName)}
          />
        </Label>
        {onRemove && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${label}`} onClick={onRemove}>
            <X aria-hidden />
          </Button>
        )}
      </div>
      {preview && (
        <p
          id={previewId}
          data-testid={previewId}
          aria-live="polite"
          className={cn("m-0 flex min-h-5 items-center gap-2 text-xs", choice?.ok ? "text-done" : "text-failed")}
        >
          {choice !== undefined && (choice.ok ? <Check aria-hidden className="size-3.5" /> : <CircleAlert aria-hidden className="size-3.5" />)}
          {choice === undefined ? "" : choice.ok ? `→ ${choice.targetRepo}` : choice.error}
        </p>
      )}
    </div>
  );
}

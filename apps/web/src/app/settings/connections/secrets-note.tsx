import { CircleAlert } from "lucide-react";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { connectionSecretsKept } from "@/server/connection-secrets";

/**
 * Over a Settings page's connection cards: where the secrets saved in them
 * go, and a warning when this factory keeps them in memory only. Where
 * secrets are kept is the running server's choice
 * (FACTORY_CONNECTION_SECRETS), so a page showing it is dynamic.
 */
export function SecretsNote() {
  const inMemory = connectionSecretsKept() === "memory";
  return (
    <>
      <p className="m-0 max-w-[640px] text-xs leading-relaxed text-muted-foreground">
        Secrets you save in a connection card go into the macOS Keychain and are never shown again; values in the env file win over them.
      </p>
      {inMemory && (
        <p role="note" aria-label="Where secrets are kept" className={cn("m-0 flex max-w-[640px] items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            This factory keeps the values you save here in memory only (<code className="font-mono">FACTORY_CONNECTION_SECRETS=memory</code>, or
            not macOS), so they won&apos;t survive a restart. Put them in the env file to keep them.
          </span>
        </p>
      )}
    </>
  );
}

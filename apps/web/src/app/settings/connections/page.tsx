import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { Page } from "@/components/shell/page";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { connectionSecretsKept } from "@/server/connection-secrets";
import { Connections } from "./connections";

// Where secrets are kept is the running server's choice (FACTORY_CONNECTION_SECRETS), not the build's.
export const dynamic = "force-dynamic";

export default function ConnectionsPage() {
  const inMemory = connectionSecretsKept() === "memory";
  return (
    <Page
      title="Connections"
      summary={
        <Link href="/settings" className="text-link hover:underline">
          Back to all settings
        </Link>
      }
      className="redesigned"
    >
      <div className="flex max-w-[880px] flex-col gap-5">
        <p className="m-0 max-w-[640px] text-xs leading-relaxed text-muted-foreground">
          What the factory and the Assistant are connected to. Secrets you save here go into the macOS Keychain and are never shown
          again; values in the env file win over them.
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
        <Connections />
      </div>
    </Page>
  );
}

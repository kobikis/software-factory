import Link from "next/link";
import { Page } from "@/components/shell/page";
import { Connections } from "./connections";

export default function ConnectionsPage() {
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
        <Connections />
      </div>
    </Page>
  );
}

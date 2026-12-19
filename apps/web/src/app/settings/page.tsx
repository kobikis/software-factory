import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import Link from "next/link";
import { Page } from "@/components/shell/page";
import { ThemeChooser } from "@/components/shell/theme-chooser";
import { Connections } from "./connections/connections";
import { SecretsNote } from "./connections/secrets-note";
import { SettingsSection } from "./settings-section";

// Where connection secrets are kept is the running server's choice (FACTORY_CONNECTION_SECRETS), not the build's.
export const dynamic = "force-dynamic";

/**
 * General settings: Slack, the factory's chat Surface, and Appearance. The
 * factory's own settings are on Factory settings.
 */
export default function GeneralSettingsPage() {
  return (
    <Page title={SETTINGS_PAGES.general.title} summary="Slack and Appearance" className="redesigned">
      <div className="flex max-w-[880px] flex-col gap-5">
        <p className="m-0 max-w-[640px] text-xs leading-relaxed text-muted-foreground">
          Slack reaches the factory: start Orders, answer its questions and decide its Gates from there. The factory&apos;s own settings are on{" "}
          <Link href={SETTINGS_PAGES.factory.path} className="text-link underline underline-offset-2">
            {SETTINGS_PAGES.factory.title}
          </Link>
          .
        </p>
        <SecretsNote />
        <Connections on="general" />
        <SettingsSection
          id="appearance"
          title="Appearance"
          description="The theme follows your system unless you choose one. This browser remembers the choice."
        >
          <ThemeChooser />
        </SettingsSection>
      </div>
    </Page>
  );
}

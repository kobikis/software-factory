import { Page } from "@/components/shell/page";
import { ThemeChooser } from "@/components/shell/theme-chooser";
import { SettingsForm } from "./settings-form";

export default function SettingsPage() {
  return (
    <Page title="Settings">
      <section aria-labelledby="appearance-heading" className="mb-6 flex flex-col gap-2">
        <h2 id="appearance-heading" className="text-base font-semibold">
          Appearance
        </h2>
        <p className="status">The theme follows your system unless you choose one. This browser remembers the choice.</p>
        <ThemeChooser />
      </section>
      <SettingsForm />
    </Page>
  );
}

import Link from "next/link";
import { SettingsForm } from "./settings-form";

export default function SettingsPage() {
  return (
    <main>
      <p>
        <Link href="/">← Orders</Link>
      </p>
      <h1>Settings</h1>
      <SettingsForm />
    </main>
  );
}

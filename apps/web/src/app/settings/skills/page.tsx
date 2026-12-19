import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { redirect } from "next/navigation";

/**
 * The old Skills page: the Factory skills (with the Built-in skills) are on
 * Factory settings now. An old `?library=assistant` link lands there too,
 * since the Assistant skills went with the Assistant (kobikis/qbot).
 */
export default async function SkillsPage() {
  redirect(`${SETTINGS_PAGES.factory.path}#factory-skills`);
}

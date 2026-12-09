import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { redirect } from "next/navigation";

/**
 * The old Skills page. Each library is on its own side's Settings page now:
 * the Factory skills (with the Built-in skills) on Factory settings, the
 * Assistant skills on Assistant settings (`?library=assistant`).
 */
export default async function SkillsPage({ searchParams }: PageProps<"/settings/skills">) {
  const { library } = await searchParams;
  redirect(library === "assistant" ? `${SETTINGS_PAGES.assistant.path}#assistant-skills` : `${SETTINGS_PAGES.factory.path}#factory-skills`);
}

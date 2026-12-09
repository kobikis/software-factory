import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { redirect } from "next/navigation";

/**
 * The old Connections page. Its cards are on each side's Settings page now
 * (CONNECTION_SETTINGS_PAGES); most are the Assistant's, so an old link (or a
 * bookmark) lands on Assistant settings, with its query (Google's `?google=`
 * outcome) kept.
 */
export default async function ConnectionsPage({ searchParams }: PageProps<"/settings/connections">) {
  redirect(`${SETTINGS_PAGES.assistant.path}${queryOf(await searchParams)}`);
}

function queryOf(params: Record<string, string | string[] | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    for (const each of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(name, each);
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

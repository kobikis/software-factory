import Link from "next/link";
import { Page } from "@/components/shell/page";
import { getForeman } from "@/server/foreman";
import { SkillLibrary } from "./skill-library";

// The library is read from the Brain each time the page loads.
export const dynamic = "force-dynamic";

export default async function SkillsPage() {
  const view = await getForeman().skills.list();
  return (
    <Page
      title="Skills"
      summary={
        <Link href="/settings" className="text-link hover:underline">
          Back to all settings
        </Link>
      }
      className="redesigned"
    >
      <div className="flex max-w-[880px] flex-col gap-5">
        <p className="m-0 max-w-[640px] text-xs leading-relaxed text-muted-foreground">
          The Skill Library: Skills you approved, each at a fixed version, in two libraries that share nothing. Factory skills reach factory Runs,
          Assistant skills reach Assistant Tasks. Agents see an enabled Skill by its description and load it when it fits; no agent can change the
          library. Every change here is one commit in the Brain.
        </p>
        <SkillLibrary view={view} />
      </div>
    </Page>
  );
}

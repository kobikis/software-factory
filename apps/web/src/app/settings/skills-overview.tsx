import { plural } from "@software-factory/foreman/client";
import { ChevronRight } from "lucide-react";
import Link from "next/link";

/** Settings' Skills section: how many Skills the library has and how many are enabled, and the way to Settings → Skills. */
export function SkillsOverview({ skills, enabled, builtIns }: { skills: number; enabled: number; builtIns: number }) {
  return (
    <>
      <p className="m-0 text-sm">
        {skills === 0 ? "No Skills added yet" : `${plural(skills, "Skill")}, ${enabled} enabled`}, and {builtIns} Built-in skills.
      </p>
      <Link href="/settings/skills" className="inline-flex w-fit items-center gap-1 text-sm font-medium text-link hover:underline">
        Manage skills
        <ChevronRight aria-hidden className="size-3.5" />
      </Link>
    </>
  );
}

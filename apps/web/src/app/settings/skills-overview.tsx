import { plural } from "@software-factory/foreman/client";
import { ChevronRight } from "lucide-react";
import Link from "next/link";

interface LibraryCount {
  readonly count: number;
  readonly enabled: number;
}

/** Settings' Skills section: how many Skills each library has and how many are enabled, and the way to Settings → Skills. */
export function SkillsOverview({ factory, assistant, builtIns }: { factory: LibraryCount; assistant: LibraryCount; builtIns: number }) {
  const counted = (library: LibraryCount, name: string) => (library.count === 0 ? `no ${name}s` : `${plural(library.count, name)}, ${library.enabled} enabled`);
  const factoryText = counted(factory, "Factory skill");
  return (
    <>
      <p className="m-0 text-sm">
        {factoryText.charAt(0).toUpperCase()}
        {factoryText.slice(1)} (and {builtIns} Built-in skills); {counted(assistant, "Assistant skill")}.
      </p>
      <Link href="/settings/skills" className="inline-flex w-fit items-center gap-1 text-sm font-medium text-link hover:underline">
        Manage skills
        <ChevronRight aria-hidden className="size-3.5" />
      </Link>
    </>
  );
}

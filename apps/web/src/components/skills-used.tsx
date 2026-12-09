import type { SkillVersion } from "@software-factory/foreman";
import { shortSkillVersion } from "@software-factory/foreman/client";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * "Skills used": the Skill Library's Skills a Run or an Assistant Task loaded,
 * each at the version it started with. With none used, `none` says so.
 */
export function SkillsUsed({ skills, none, className }: { skills: readonly SkillVersion[]; none?: ReactNode; className?: string }) {
  return (
    <section aria-label="Skills used" className={cn("flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground", className)}>
      <span>Skills used:</span>
      {skills.length === 0 ? (
        <span>{none}</span>
      ) : (
        <ul className="m-0 flex list-none flex-wrap gap-x-3 p-0">
          {skills.map((skill) => (
            <li key={skill.name}>
              <span className="font-mono text-foreground/85">{skill.name}</span> version <code title={skill.version}>{shortSkillVersion(skill.version)}</code>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

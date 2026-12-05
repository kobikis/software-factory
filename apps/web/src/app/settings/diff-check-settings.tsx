import { diffCheckSettingsView, type TargetRepoDiffCheckSettings } from "@software-factory/foreman/client";
import { CircleAlert } from "lucide-react";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";

/**
 * Settings' Diff check section: each Target Repo's effective Diff check
 * settings, read from its Run Recipe on the default branch when the page
 * loads (README "Diff check settings").
 */
export function DiffCheckSettings({ repos }: { repos: readonly TargetRepoDiffCheckSettings[] }) {
  if (repos.length === 0) {
    return <p className="m-0 text-sm text-muted-foreground">No Target Repos yet: each one shows here once an Order starts on it.</p>;
  }
  return (
    <ul aria-label="Target Repos' Diff check settings" className="m-0 flex list-none flex-col gap-4 p-0">
      {repos.map(({ targetRepo, settings }) => {
        const view = diffCheckSettingsView(settings);
        return (
          <li key={targetRepo}>
            <section aria-label={targetRepo} className="flex flex-col gap-2 rounded-lg border border-border-subtle px-3 py-2.5 text-sm">
              <h3 className="m-0 font-mono text-sm font-medium">{targetRepo}</h3>
              <p className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", view.problem ? TONE_CLASSES.needsYou.text : "text-muted-foreground")}>
                {view.problem && <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
                <span data-testid="diff-check-source">{view.source}</span>
              </p>
              <dl className="m-0 grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                {view.rows.map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-muted-foreground">{row.label}</dt>
                    <dd className="m-0 min-w-0 break-words">
                      {row.items === undefined ? (
                        row.value
                      ) : (
                        <ul aria-label={row.label} className="m-0 list-none p-0">
                          {row.items.map((item) => (
                            <li key={item} className="font-mono">
                              {item}
                            </li>
                          ))}
                        </ul>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </li>
        );
      })}
    </ul>
  );
}

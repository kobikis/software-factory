"use client";

import { THEME_PREFERENCES, useThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** System, Dark or Light: the owner's theme, remembered in this browser. */
export function ThemeChooser() {
  const [preference, setPreference] = useThemePreference();
  return (
    <div role="radiogroup" aria-label="Theme" className="flex w-fit rounded-lg border border-border bg-popover p-[3px]">
      {THEME_PREFERENCES.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={preference === value}
          onClick={() => setPreference(value)}
          className={cn(
            "h-7 rounded-md bg-transparent px-3 text-sm text-muted-foreground hover:text-foreground",
            preference === value && "bg-accent font-medium text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

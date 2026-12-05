"use client";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { THEME_PREFERENCES, useThemePreference } from "@/lib/theme";

/** System, Dark or Light: the owner's theme, remembered in this browser. */
export function ThemeChooser() {
  const [preference, setPreference] = useThemePreference();
  return <SegmentedControl label="Theme" choices={THEME_PREFERENCES} value={preference} onChange={setPreference} />;
}

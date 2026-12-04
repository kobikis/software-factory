"use client";

import { useSyncExternalStore } from "react";
import { THEME_STORAGE_KEY as STORAGE_KEY } from "./theme-script";

/**
 * The owner's theme choice. "system" follows `prefers-color-scheme`; "dark" and
 * "light" override it. The override is stored in this browser and shown as
 * `<html data-theme>`, which theme.css reads.
 */
export type ThemePreference = "system" | "dark" | "light";

export const THEME_PREFERENCES: readonly { readonly value: ThemePreference; readonly label: string }[] = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

const CHANGED = "sf-theme-changed";

function readPreference(): ThemePreference {
  const theme = document.documentElement.dataset.theme;
  return theme === "dark" || theme === "light" ? theme : "system";
}

function applyPreference(preference: ThemePreference): void {
  const root = document.documentElement;
  try {
    if (preference === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
  if (preference === "system") delete root.dataset.theme;
  else root.dataset.theme = preference;
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void): () => void {
  // Another tab's choice arrives as a storage event.
  const fromOtherTab = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    const value = event.newValue;
    const root = document.documentElement;
    if (value === "dark" || value === "light") root.dataset.theme = value;
    else delete root.dataset.theme;
    onChange();
  };
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", fromOtherTab);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", fromOtherTab);
  };
}

/** The owner's theme choice and a setter that stores it. The server renders "system". */
export function useThemePreference(): [ThemePreference, (preference: ThemePreference) => void] {
  const preference = useSyncExternalStore(subscribe, readPreference, () => "system" as const);
  return [preference, applyPreference];
}

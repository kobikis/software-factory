"use client";

import { useEffect, useState } from "react";

/** Where this browser remembers which Settings sections the owner collapsed, by their anchor (`memory`, `assistant-skills`, …). */
export const SECTIONS_COLLAPSED_KEY = "sf.sections.collapsed";

/** The names collapsed in this browser under `storeKey`. */
function collapsedNames(storeKey: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storeKey) ?? "[]");
    return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Whether the card or section `name` is collapsed, remembered in this browser
 * under `storeKey` (one list of names per kind of card); open by default.
 */
export function useCollapsed(storeKey: string, name: string): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    setCollapsed(collapsedNames(storeKey).includes(name));
  }, [storeKey, name]);
  return [
    collapsed,
    (next) => {
      setCollapsed(next);
      try {
        const others = collapsedNames(storeKey).filter((entry) => entry !== name);
        localStorage.setItem(storeKey, JSON.stringify(next ? [...others, name] : others));
      } catch {
        // Not remembered, but still shown.
      }
    },
  ];
}

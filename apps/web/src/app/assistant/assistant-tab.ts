/** The Assistant page's tabs, as `?tab=` names them, with their labels. Memory is on Assistant settings. */
export const ASSISTANT_TABS = [
  { id: "chat", label: "Chat" },
  { id: "activity", label: "Activity" },
  { id: "notes", label: "Notes" },
] as const;

export type AssistantTab = (typeof ASSISTANT_TABS)[number]["id"];

/** The Activity tab showing one Task's lookups only: where each Task in the chat links. */
export function taskActivityHref(taskId: string): string {
  return `/assistant?tab=activity&task=${encodeURIComponent(taskId)}`;
}

/** The tab `?tab=` names, else Chat. */
export function assistantTab(
  param: string | string[] | undefined,
): AssistantTab {
  return ASSISTANT_TABS.find((tab) => tab.id === param)?.id ?? "chat";
}

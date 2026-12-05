/** The Assistant page's tabs, as `?tab=` names them, with their labels. */
export const ASSISTANT_TABS = [
  { id: "chat", label: "Chat" },
  { id: "memory", label: "Memory" },
  { id: "activity", label: "Activity" },
] as const;

export type AssistantTab = (typeof ASSISTANT_TABS)[number]["id"];

/** The tab `?tab=` names, else Chat. */
export function assistantTab(
  param: string | string[] | undefined,
): AssistantTab {
  return ASSISTANT_TABS.find((tab) => tab.id === param)?.id ?? "chat";
}

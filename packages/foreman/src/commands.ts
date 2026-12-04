/**
 * Commands are the only way a Surface asks the Foreman to do something.
 * Every Surface sends the same commands (ADR-0005).
 */
export type ForemanCommand = StartOrder;

export interface StartOrder {
  readonly type: "StartOrder";
  /** The owner's request, in their words. */
  readonly request: string;
  /** The Target Repo, as `owner/name`. */
  readonly targetRepo: string;
}

export type CommandResult =
  | { readonly ok: true; readonly orderId: string }
  | { readonly ok: false; readonly error: string };

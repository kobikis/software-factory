/**
 * The triage labels the Foreman puts on the tracker (docs/agents/triage-labels.md),
 * in one place.
 */

/** A published spec or Ticket is ready for an agent to work on. */
export const READY_FOR_AGENT = "ready-for-agent";

/** A Ticket failed every attempt and needs a human. */
export const READY_FOR_HUMAN = "ready-for-human";

/**
 * A Ticket whose Run waits on the owner's answer. It follows Sandcastle's
 * proposed ask-a-human pattern too, so other tools read it the same way.
 */
export const NEEDS_INFO = "needs-info";

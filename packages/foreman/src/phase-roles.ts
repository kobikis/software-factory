/**
 * The Roles of the Runs an Order's phases start, as `RunView.role` holds them
 * (a Ticket Run takes its Ticket's Role instead). Plain values, so browser
 * code can import them from `@software-factory/foreman/client`.
 */

/** The PM: grilling, the spec and cutting Tickets. */
export const PM_ROLE = "pm";

/** An Onboarding Run: the sandbox image and the Run Recipe are devops work. */
export const ONBOARDING_ROLE = "devops";

/** A Verifier Run, judging the Holdout Scenarios. */
export const VERIFIER_ROLE = "verifier";

/** A Retro Run. It runs on the PM's model. */
export const RETRO_ROLE = "retro";

/** The Order's changelog Run: one Implementer-kind Run, before Verifying, that may change only the changelog. */
export const CHANGELOG_ROLE = "changelog";

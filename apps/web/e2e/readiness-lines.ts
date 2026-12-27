// Each Order's conversation says when its Readiness check starts and that it passed, which the canned
// runner has it do at once. A test that finds messages by their position leaves those two lines out.

/** What only the lines of a Readiness check that passes say. */
export const READINESS_LINE = /\bis ready to build on\b/;

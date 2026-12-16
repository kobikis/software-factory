/**
 * A lookup the Assistant can't make because the source isn't connected (or
 * its gateway is down). Its message says so, with a hint where the owner can
 * connect it, for the model to relay rather than "nothing found".
 */
export class NotConnectedError extends Error {
  constructor(what: string, hint = "") {
    super(hint === "" ? what : `${what} ${hint}`);
    this.name = "NotConnectedError";
  }
}

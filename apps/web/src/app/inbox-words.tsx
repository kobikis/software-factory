import type { InboxText } from "@software-factory/foreman";
import { Fragment } from "react";

/** Words every Surface shows the same (from the Foreman's inbox texts), with their code parts in `<code>`. */
export function InboxWords({ text }: { text: InboxText }) {
  return (
    <>
      {text.map((part, index) => (
        <Fragment key={index}>{typeof part === "string" ? part : <code>{part.code}</code>}</Fragment>
      ))}
    </>
  );
}

"use client";

import type { AssistantNotice } from "@software-factory/foreman";
import { useForemanOrders } from "../use-foreman-orders";

const KIND_LABELS: Record<AssistantNotice["kind"], string> = { Digest: "Digest", Urgent: "Urgent" };

/** The Assistant's weekday digests and urgent news, newest first. Slack's factory channel gets the same. */
export function AssistantNotices() {
  const { assistantNotices } = useForemanOrders();

  return (
    <section aria-labelledby="assistant-notices-heading">
      <h2 id="assistant-notices-heading">Digest and urgent news</h2>
      {assistantNotices.length === 0 ? (
        <p className="status">
          Nothing yet. The digest arrives at 08:00 on weekdays; otherwise the Assistant stays quiet unless something is urgent.
        </p>
      ) : (
        <ol className="conversation" aria-label="Assistant notices">
          {assistantNotices.toReversed().map((notice) => (
            <li key={notice.id} className={notice.kind === "Urgent" ? "message message-urgent" : "message"}>
              <span className="message-meta">
                <strong>{KIND_LABELS[notice.kind]}</strong>
                <time dateTime={notice.at}> · {new Date(notice.at).toLocaleString()}</time>
              </span>
              <p className="assistant-result">{notice.text}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

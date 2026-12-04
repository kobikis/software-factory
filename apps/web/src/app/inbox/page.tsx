import { Suspense } from "react";
import { Inbox } from "./inbox";

// The selected item comes from `?item=`, which only the browser knows when the page is prerendered.
export default function InboxPage() {
  return (
    <Suspense>
      <Inbox />
    </Suspense>
  );
}

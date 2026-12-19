# A chat message carries at most 10 files and 25 MB together

Status: Superseded (2026-12-19): the Assistant moved to kobikis/qbot.

Spec #231 caps each Attachment at 25 MB. A chat message (not a note) is also capped as a whole: at most 10 files, and 25 MB for all of them together. The refusals are "A message can carry at most 10 files." and "The files on one message can be at most 25 MB together." The browser, the web server, the Foreman (the count) and the zone all check (`CHAT_ATTACHMENTS_MAX_COUNT`, `CHAT_ATTACHMENTS_MAX_BYTES` and `chatAttachmentsRefusal` in `packages/assistant/src/protocol.ts`). This departs from #231's "25 MB per file" for a message with several files. Ticket #235 built it; the sandbox couldn't comment on #231 or #235 because GitHub writes are refused there, so this ADR is the record.

The web chat sends files as base64 inside the JSON `StartAssistantTask` command. 25 MB of base64 is about 33.4 MB, which fits the login proxy's 40 MB body cap (`proxyClientMaxBodySize` in `apps/web/next.config.ts`). The same command crosses the Foreman's IPC and the zone's stdin as one line. The file count bounds the names kept on the Task and in memory.

## Considered Options

- **Only the per-file cap, with the proxy's body cap raised to fit 10 × 25 MB** (about 340 MB of JSON in one request and one IPC line). Rejected: one message would hold hundreds of megabytes in the web server, the Foreman and the zone at once.
- **Chat files as multipart form data, as a note's Attachments are.** This lifts the 25 MB total, but needs a second upload path and a handle for files between the web server and the zone. Left for when the owner wants several large files on one message.

## Consequences

Two 20 MB photos go as two messages. A Verifier reads the total and the count as this recorded decision, not as failures against "25 MB per file".

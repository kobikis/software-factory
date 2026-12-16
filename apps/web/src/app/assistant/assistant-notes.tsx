"use client";

import { attachmentRefusal } from "@software-factory/assistant/protocol";
import type { AssistantNote, AssistantNoteAttachment } from "@software-factory/foreman";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Markdown, webLink } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { askAssistant } from "./assistant-request";

type Loaded = { readonly notes: readonly AssistantNote[]; readonly total: number } | { readonly error: string } | undefined;
/** What the tab shows beside the list: a note, the form for a new one or for changing one, or nothing. */
type Open = { readonly view: AssistantNote } | { readonly edit: AssistantNote | undefined } | undefined;
/** A file the owner picked to add, with its caption. */
type Picked = { readonly file: File; readonly caption: string };

const NOTES = "/api/assistant/notes";
const notePath = (noteId: string) => `${NOTES}/${encodeURIComponent(noteId)}`;
const filePath = (noteId: string, attachmentId: string) => `${notePath(noteId)}/attachments/${encodeURIComponent(attachmentId)}`;

/**
 * The Assistant page's Notes: the owner's Assistant notes (ADR-0021: only
 * they save one), newest first, with search; a note's text and files; and
 * creating, editing and deleting one. Each is read from the Assistant's zone
 * when shown, and the factory keeps none of it.
 */
export function AssistantNotes() {
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<Loaded>(undefined);
  const [open, setOpen] = useState<Open>(undefined);
  const [reloads, setReloads] = useState(0);
  const reload = useCallback(() => setReloads((count) => count + 1), []);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () =>
        void askAssistant<{ notes: AssistantNote[]; total: number }>(`${NOTES}/search`, { search: search.trim() }).then((reply) => {
          if (current) setLoaded(reply.ok ? { notes: reply.notes, total: reply.total } : { error: reply.error });
        }),
      250,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search, reloads]);

  const shown = (note: AssistantNote | undefined) => {
    setOpen(note && { view: note });
    reload();
  };

  if (loaded && "error" in loaded) return <p role="alert" className="m-0 rounded-xl border border-failed/40 px-4 py-3 text-sm text-failed">Couldn&apos;t read the Assistant&apos;s notes: {loaded.error}</p>;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <section aria-label="Your notes" className="flex min-w-0 flex-col gap-3">
        <form role="search" aria-label="Search notes" className="flex items-end gap-2" onSubmit={(event) => event.preventDefault()}>
          <Label className="flex-1">
            Search notes
            <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Words in a title, text or caption" />
          </Label>
          <Button type="button" onClick={() => setOpen({ edit: undefined })}>New note</Button>
        </form>
        {loaded === undefined ? (
          <p role="status" className="m-0 text-sm text-muted-foreground">Reading your notes…</p>
        ) : (
          <>
            <p role="status" aria-label="Notes summary" className="m-0 text-sm text-muted-foreground">{loaded.total === 0 ? (search.trim() ? "No notes match." : "No notes yet.") : `${loaded.total} ${loaded.total === 1 ? "note" : "notes"}`}</p>
            <ul aria-label="Notes" className="m-0 flex list-none flex-col gap-1.5 p-0">
              {loaded.notes.map((note) => (
                <li key={note.id}>
                  <button
                    type="button"
                    aria-current={open && "view" in open && open.view.id === note.id ? "true" : undefined}
                    onClick={() => setOpen({ view: note })}
                    className="flex w-full flex-col rounded-lg border border-border-subtle bg-card px-3 py-2 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[current]:border-primary"
                  >
                    <span className="font-medium">{note.title || "Untitled"}</span>
                    <time dateTime={note.createdAt} className="text-xs text-muted-foreground">{new Date(note.createdAt).toLocaleString()}</time>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {open && "view" in open && <NoteView key={open.view.id} note={open.view} onEdit={() => setOpen({ edit: open.view })} onDeleted={() => shown(undefined)} />}
      {open && "edit" in open && <NoteForm key={open.edit?.id ?? "new"} note={open.edit} onSaved={shown} onCancel={() => setOpen(open.edit && { view: open.edit })} />}
    </div>
  );
}

function Attachment({ noteId, attachment }: { noteId: string; attachment: AssistantNoteAttachment }) {
  const src = filePath(noteId, attachment.id);
  const label = attachment.caption || attachment.name;
  return (
    <figure className="m-0 flex flex-col gap-1">
      {attachment.kind === "image" ? (
        // A note's own file, served by the factory: never a remote image.
        <img src={src} alt={label} className="max-h-96 max-w-full rounded-lg object-contain" />
      ) : attachment.kind === "audio" ? (
        <audio controls preload="metadata" src={src} aria-label={label} />
      ) : (
        <video controls preload="metadata" src={src} aria-label={label} className="max-h-96 max-w-full rounded-lg" />
      )}
      <figcaption className="text-xs text-muted-foreground">
        {attachment.name}
        {attachment.caption && ` · ${attachment.caption}`}
      </figcaption>
    </figure>
  );
}

function NoteView({ note, onEdit, onDeleted }: { note: AssistantNote; onEdit: () => void; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = note.title || "Untitled";
  async function remove() {
    const reply = await askAssistant(notePath(note.id), undefined, "DELETE");
    if (reply.ok) onDeleted();
    else setError(reply.error);
  }
  return (
    <article aria-label={title} className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-card px-4 py-3">
      <h2 className="m-0 text-lg font-semibold">{title}</h2>
      <Markdown source={note.body} renderLink={webLink} />
      {note.attachments.length > 0 && (
        <ul aria-label="Attachments" className="m-0 flex list-none flex-col gap-3 p-0">
          {note.attachments.map((attachment) => (
            <li key={attachment.id}>
              <Attachment noteId={note.id} attachment={attachment} />
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="m-0 text-sm text-failed">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onEdit}>Edit</Button>
        {confirming ? (
          <span role="group" aria-label={`Delete “${title}”?`} className="flex items-center gap-2 text-sm">
            Delete it and its files? This can&apos;t be undone.
            <Button size="sm" variant="destructive" onClick={() => void remove()}>Delete</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
          </span>
        ) : (
          <Button size="sm" variant="ghost" className="text-failed" aria-label={`Delete “${title}”…`} onClick={() => setConfirming(true)}>Delete…</Button>
        )}
      </div>
    </article>
  );
}

/** The form for a new note (no `note`) or for changing one: title, Markdown text, each file's caption, removing files, and adding files. */
function NoteForm({ note, onSaved, onCancel }: { note: AssistantNote | undefined; onSaved: (note: AssistantNote) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [kept, setKept] = useState<readonly AssistantNoteAttachment[]>(note?.attachments ?? []);
  const [captions, setCaptions] = useState<Readonly<Record<string, string>>>(Object.fromEntries(kept.map((attachment) => [attachment.id, attachment.caption])));
  const [picked, setPicked] = useState<readonly Picked[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function pick(files: FileList | null) {
    const refusals: string[] = [];
    const taken = [...(files ?? [])].filter((file) => {
      const refusal = attachmentRefusal(file.name, file.type, file.size);
      if (refusal) refusals.push(refusal);
      return refusal === undefined;
    });
    setError(refusals.length > 0 ? refusals.join(" ") : null);
    setPicked((before) => [...before, ...taken.map((file) => ({ file, caption: "" }))]);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const saved = note
      ? await askAssistant<{ note: AssistantNote }>(notePath(note.id), { title, body, captions: Object.fromEntries(kept.map((attachment) => [attachment.id, captions[attachment.id] ?? ""])) }, "PATCH")
      : await askAssistant<{ note: AssistantNote }>(NOTES, { title, body });
    let reply = saved;
    for (const removed of (note?.attachments ?? []).filter((attachment) => !kept.includes(attachment))) {
      if (reply.ok) reply = await askAssistant<{ note: AssistantNote }>(filePath(reply.note.id, removed.id), undefined, "DELETE");
    }
    for (const { file, caption } of picked) {
      if (!reply.ok) break;
      const form = new FormData();
      form.set("file", file);
      form.set("caption", caption);
      reply = await askAssistant<{ note: AssistantNote }>(`${notePath(reply.note.id)}/attachments`, form);
    }
    setSaving(false);
    if (reply.ok) onSaved(reply.note);
    else setError(reply.error);
  }

  return (
    <form aria-label={note ? `Edit “${note.title || "Untitled"}”` : "New note"} onSubmit={save} className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-card px-4 py-3">
      <Label>
        Title
        <Input value={title} onChange={(event) => setTitle(event.target.value)} required />
      </Label>
      <Label>
        Text (Markdown; links work)
        <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={6} />
      </Label>
      {(kept.length > 0 || picked.length > 0) && (
        <ul aria-label="Files" className="m-0 flex list-none flex-col gap-2 p-0">
          {kept.map((attachment) => (
            <li key={attachment.id} className="flex items-end gap-2">
              <Label className="flex-1">
                Caption for {attachment.name}
                <Input value={captions[attachment.id] ?? ""} onChange={(event) => setCaptions({ ...captions, [attachment.id]: event.target.value })} />
              </Label>
              <Button type="button" variant="ghost" aria-label={`Remove ${attachment.name}`} onClick={() => setKept(kept.filter((other) => other !== attachment))}>Remove</Button>
            </li>
          ))}
          {picked.map((entry, index) => (
            <li key={`${entry.file.name}-${index}`} className="flex items-end gap-2">
              <Label className="flex-1">
                Caption for {entry.file.name}
                <Input value={entry.caption} onChange={(event) => setPicked(picked.map((other, at) => (at === index ? { ...other, caption: event.target.value } : other)))} />
              </Label>
              <Button type="button" variant="ghost" aria-label={`Remove ${entry.file.name}`} onClick={() => setPicked(picked.filter((_, at) => at !== index))}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <Label>
        Add images, audio or video (up to 25 MB each)
        <Input type="file" multiple accept="image/*,audio/*,video/*" onChange={(event) => (pick(event.target.files), (event.target.value = ""))} />
      </Label>
      {error && <p role="alert" className="m-0 text-sm text-failed">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save note"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

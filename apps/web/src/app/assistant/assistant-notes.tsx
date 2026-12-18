"use client";

import { attachmentRefusal } from "@software-factory/assistant/protocol";
import type { AssistantNote, AssistantNoteAttachment } from "@software-factory/foreman";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Markdown, webLink } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { isList, listCounts } from "@software-factory/foreman/client";
import { ListView, NewListForm } from "./assistant-list-view";
import { askAssistant } from "./assistant-request";

type Loaded = { readonly notes: readonly AssistantNote[]; readonly total: number } | { readonly error: string } | undefined;
/** What the tab shows beside the list: a note (`focus`: move focus to it, after the form closes), the form for a new one or for changing one, or nothing. */
type Open = { readonly view: AssistantNote; readonly focus?: boolean } | { readonly edit: AssistantNote | undefined } | { readonly newList: true } | undefined;
/** A file the owner picked to add, with its caption. */
type Picked = { readonly file: File; readonly caption: string };
const NOTES = "/api/assistant/notes";
const notePath = (noteId: string) => `${NOTES}/${encodeURIComponent(noteId)}`;
const filePath = (noteId: string, attachmentId: string) => `${notePath(noteId)}/attachments/${encodeURIComponent(attachmentId)}`;

/** The Assistant page's Notes (ADR-0021: only the owner saves one): newest first, with search; a note's text and files; creating, editing and deleting one. Each is read from the zone when shown; the factory keeps none of it. */
export function AssistantNotes() {
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<Loaded>(undefined);
  const [open, setOpen] = useState<Open>(undefined);
  const [reloads, setReloads] = useState(0);
  const reload = useCallback(() => setReloads((count) => count + 1), []);
  const newNote = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let current = true;
    const read = () => askAssistant<{ notes: AssistantNote[]; total: number }>(`${NOTES}/search`, { search: search.trim() });
    const timer = setTimeout(() => void read().then((reply) => current && setLoaded(reply.ok ? { notes: reply.notes, total: reply.total } : { error: reply.error })), 250);
    return () => void ((current = false), clearTimeout(timer));
  }, [search, reloads]);

  /** Closes the form, or a deleted note, onto `note` (focus on its heading) or onto nothing (focus on New note); reloads the list when something `changed`. */
  const closeOnto = (note: AssistantNote | undefined, changed = true) => {
    setOpen(note && { view: note, focus: true });
    if (!note) newNote.current?.focus();
    if (changed) reload();
  };

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <section aria-label="Your notes" className="flex min-w-0 flex-col gap-3">
        <form role="search" aria-label="Search notes" className="flex items-end gap-2" onSubmit={(event) => event.preventDefault()}>
          <Label className="flex-1">Search notes<Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Words in a title, text, caption, file name or list item" /></Label>
          <Button ref={newNote} type="button" onClick={() => setOpen({ edit: undefined })}>New note</Button>
          <Button type="button" variant="outline" onClick={() => setOpen({ newList: true })}>New list</Button>
        </form>
        {loaded === undefined ? (
          <p role="status" className="m-0 text-sm text-muted-foreground">Reading your notes…</p>
        ) : "error" in loaded ? (
          // The search box, New note and an open form stay: a new search, or the next reload, tries again.
          <p role="alert" className="m-0 rounded-xl border border-failed/40 px-4 py-3 text-sm text-failed">Couldn&apos;t read the Assistant&apos;s notes: {loaded.error}</p>
        ) : (
          <>
            <p role="status" aria-label="Notes summary" className="m-0 text-sm text-muted-foreground">{loaded.total === 0 ? (search.trim() ? "No notes match." : "No notes yet.") : `${loaded.total} ${loaded.total === 1 ? "note" : "notes"}`}</p>
            <ul aria-label="Notes" className="m-0 flex list-none flex-col gap-1.5 p-0">
              {loaded.notes.map((note) => (
                <li key={note.id}>
                  <button type="button" aria-current={open && "view" in open && open.view.id === note.id ? "true" : undefined} onClick={() => setOpen({ view: note, focus: true })} className="flex w-full flex-col rounded-lg border border-border-subtle bg-card px-3 py-2 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[current]:border-primary">
                    <span className="font-medium">{note.title || "Untitled"}</span>
                    {isList(note) ? (
                      <span className="text-xs text-muted-foreground">List · {listCounts(note)}</span>
                    ) : (
                      <time dateTime={note.createdAt} className="text-xs text-muted-foreground">{new Date(note.createdAt).toLocaleString()}</time>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {open && "view" in open && isList(open.view) && <ListView key={open.view.id} list={open.view} focus={open.focus === true} onChanged={reload} onDeleted={() => closeOnto(undefined)} />}
      {open && "view" in open && !isList(open.view) && <NoteView key={open.view.id} note={open.view} focus={open.focus === true} onEdit={() => setOpen({ edit: open.view })} onDeleted={() => closeOnto(undefined)} />}
      {open && "newList" in open && <NewListForm onCreated={(list) => closeOnto(list)} onCancel={() => closeOnto(undefined, false)} />}
      {open && "edit" in open && <NoteForm key={open.edit?.id ?? "new"} note={open.edit} onSaved={closeOnto} onStored={reload} onCancel={() => closeOnto(open.edit, false)} />}
    </div>
  );
}

function Attachment({ noteId, attachment }: { noteId: string; attachment: AssistantNoteAttachment }) {
  const src = filePath(noteId, attachment.id);
  const label = attachment.caption || attachment.name;
  return (
    <figure className="m-0 flex flex-col gap-1">
      {/* A note's own file, served by the factory: never a remote image. */}
      {attachment.kind === "image" && <img src={src} alt={label} className="max-h-96 max-w-full rounded-lg object-contain" />}
      {attachment.kind === "audio" && <audio controls preload="metadata" src={src} aria-label={label} />}
      {attachment.kind === "video" && <video controls preload="metadata" src={src} aria-label={label} className="max-h-96 max-w-full rounded-lg" />}
      <figcaption className="text-xs text-muted-foreground">{attachment.caption ? `${attachment.name} · ${attachment.caption}` : attachment.name}</figcaption>
    </figure>
  );
}

function NoteView({ note, focus, onEdit, onDeleted }: { note: AssistantNote; focus: boolean; onEdit: () => void; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState<boolean>(); // false after Keep, which puts focus back on Delete…
  const [deleting, setDeleting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const confirmation = useRef<HTMLSpanElement>(null);
  useEffect(() => void (focus && heading.current?.focus()), [focus]);
  // Delete… goes away when pressed: focus moves to the question that replaces it, and back to Delete… after Keep.
  useEffect(() => void (confirming ? confirmation.current?.focus() : confirming === false && deleteButton.current?.focus()), [confirming]);
  const [error, setError] = useState<string | null>(null);
  const title = note.title || "Untitled";
  async function remove() {
    setDeleting(true);
    const reply = await askAssistant(notePath(note.id), undefined, "DELETE");
    if (reply.ok) return onDeleted();
    setDeleting(false);
    setError(reply.error);
  }
  return (
    <article aria-label={title} className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-card px-4 py-3">
      <h2 ref={heading} tabIndex={-1} className="m-0 text-lg font-semibold outline-none">{title}</h2>
      <Markdown source={note.body} renderLink={webLink} />
      {note.attachments.length > 0 && (
        <ul aria-label="Attachments" className="m-0 flex list-none flex-col gap-3 p-0">
          {note.attachments.map((attachment) => <li key={attachment.id}><Attachment noteId={note.id} attachment={attachment} /></li>)}
        </ul>
      )}
      {error && <p role="alert" className="m-0 text-sm text-failed">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onEdit}>Edit</Button>
        {confirming ? (
          <span ref={confirmation} tabIndex={-1} role="group" aria-label={`Delete “${title}”?`} className="flex items-center gap-2 text-sm outline-none">
            Delete it and its files? This can&apos;t be undone.
            <Button size="sm" variant="destructive" disabled={deleting} onClick={() => void remove()}>{deleting ? "Deleting…" : "Delete"}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
          </span>
        ) : (
          <Button ref={deleteButton} size="sm" variant="ghost" className="text-failed" aria-label={`Delete “${title}”…`} onClick={() => setConfirming(true)}>Delete…</Button>
        )}
      </div>
    </article>
  );
}

/** The form for a new note (no `note`) or for changing one: title, Markdown text, each file's caption, removing files, and adding files. */
function NoteForm({ note, onSaved, onStored, onCancel }: { note: AssistantNote | undefined; onSaved: (note: AssistantNote) => void; onStored: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  // The note as the zone last returned it: after a save that failed part way, a retry saves against it.
  const [base, setBase] = useState(note);
  const [removed, setRemoved] = useState<readonly string[]>([]);
  const kept = (base?.attachments ?? []).filter((attachment) => !removed.includes(attachment.id));
  const [captions, setCaptions] = useState<Readonly<Record<string, string>>>({});
  const caption = (attachment: AssistantNoteAttachment) => captions[attachment.id] ?? attachment.caption;
  const [picked, setPicked] = useState<readonly Picked[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function pick(files: FileList | null) {
    const checked = [...(files ?? [])].map((file) => ({ file, refusal: attachmentRefusal(file.name, file.type, file.size) }));
    setError(checked.flatMap(({ refusal }) => refusal ?? []).join(" ") || null);
    setPicked((before) => [...before, ...checked.flatMap(({ file, refusal }) => (refusal ? [] : [{ file, caption: "" }]))]);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    let latest = base;
    const step = async (path: string, payload: unknown, method?: "PATCH" | "DELETE") => {
      const reply = await askAssistant<{ note: AssistantNote }>(path, payload, method);
      if (reply.ok) latest = reply.note;
      else setError(reply.error);
      return reply.ok;
    };
    let ok = await (base ? step(notePath(base.id), { title, body, captions: Object.fromEntries(kept.map((attachment) => [attachment.id, caption(attachment)])) }, "PATCH") : step(NOTES, { title, body }));
    for (const attachment of latest?.attachments.filter(({ id }) => removed.includes(id)) ?? []) ok = ok && (await step(filePath(latest!.id, attachment.id), undefined, "DELETE"));
    let left = picked;
    while (ok && left[0]) {
      const form = new FormData();
      for (const [key, value] of Object.entries(left[0])) form.set(key, value);
      ok = await step(`${notePath(latest!.id)}/attachments`, form);
      left = ok ? left.slice(1) : left;
    }
    setSaving(false);
    setBase(latest);
    setPicked(left);
    if (ok && latest) return onSaved(latest);
    if (latest !== base) onStored(); // part of it was saved: the list shows it
  }

  return (
    <form aria-label={base ? `Edit “${base.title || "Untitled"}”` : "New note"} onSubmit={save} className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-card px-4 py-3">
      <Label>Title<Input value={title} onChange={(event) => setTitle(event.target.value)} required /></Label>
      <Label>Text (Markdown; links work)<Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={6} /></Label>
      {(kept.length > 0 || picked.length > 0) && (
        <ul aria-label="Files" className="m-0 flex list-none flex-col gap-2 p-0">
          {kept.map((kept) => <FileRow key={kept.id} name={kept.name} caption={caption(kept)} onCaption={(text) => setCaptions({ ...captions, [kept.id]: text })} onRemove={() => setRemoved([...removed, kept.id])} />)}
          {picked.map(({ file, caption }, index) => <FileRow key={`${file.name}-${index}`} name={file.name} caption={caption} onCaption={(text) => setPicked(picked.map((other, at) => (at === index ? { ...other, caption: text } : other)))} onRemove={() => setPicked(picked.filter((_, at) => at !== index))} />)}
        </ul>
      )}
      <Label>Add images, audio or video (up to 25 MB each)<Input type="file" multiple accept="image/*,audio/*,video/*" onChange={(event) => (pick(event.target.files), (event.target.value = ""))} /></Label>
      {error && <p role="alert" className="m-0 text-sm text-failed">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save note"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** One file in the form, kept or newly picked: its caption, and Remove. */
function FileRow({ name, caption, onCaption, onRemove }: { name: string; caption: string; onCaption: (text: string) => void; onRemove: () => void }) {
  return (
    <li className="flex items-end gap-2">
      <Label className="flex-1">Caption for {name}<Input value={caption} onChange={(event) => onCaption(event.target.value)} /></Label>
      <Button type="button" variant="ghost" aria-label={`Remove ${name}`} onClick={onRemove}>Remove</Button>
    </li>
  );
}

"use client";

import type { AssistantListItem, AssistantNote, ListChange } from "@software-factory/foreman";
import { isEntry, isPlainItem, LIST_NAME_MAX_LENGTH, listCounts } from "@software-factory/foreman/client";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { askAssistant } from "./assistant-request";

// A list on the Notes tab (spec #273): its plain items as checkboxes, ticked
// ones under "Done (n)", its entries as an editable two-column table, an
// Add item box, moving items up and down, and Delete….

type List = AssistantNote & { readonly items: readonly AssistantListItem[] };
/** A change as the list's route takes it: items to add go as typed, and the server reads them as chat does. */
type Edit = Exclude<ListChange, { readonly type: "add" }> | { readonly type: "add"; readonly items: string };
const LISTS = "/api/assistant/lists";
const listPath = (listId: string) => `${LISTS}/${encodeURIComponent(listId)}`;

/** The form for a new list: its name, and Create list. */
export function NewListForm({ onCreated, onCancel }: { onCreated: (list: AssistantNote) => void; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function create(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const reply = await askAssistant<{ note: AssistantNote }>(LISTS, { title });
    setSaving(false);
    if (reply.ok) onCreated(reply.note);
    else setError(reply.error);
  }
  return (
    <form aria-label="New list" onSubmit={create} className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-card px-4 py-3">
      <Label>Name<Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={LIST_NAME_MAX_LENGTH} required placeholder="groceries, packing, phones…" /></Label>
      {error && <p role="alert" className="m-0 text-sm text-failed">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{saving ? "Creating…" : "Create list"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** One list, changed in place: every change is saved at once and the list redrawn as the zone keeps it. */
export function ListView({ list: initial, focus, onChanged, onDeleted }: { list: List; focus: boolean; onChanged: () => void; onDeleted: () => void }) {
  const [list, setList] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [confirming, setConfirming] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const confirmation = useRef<HTMLSpanElement>(null);
  useEffect(() => void (focus && heading.current?.focus()), [focus]);
  useEffect(() => void (confirming ? confirmation.current?.focus() : confirming === false && deleteButton.current?.focus()), [confirming]);

  async function change(next: Edit): Promise<boolean> {
    setBusy(true);
    const reply = await askAssistant<{ note: List }>(listPath(list.id), { change: next }, "PATCH");
    setBusy(false);
    if (!reply.ok) {
      setError(reply.error);
      return false;
    }
    setError(null);
    setList(reply.note);
    onChanged();
    return true;
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    if (adding.trim() === "") return;
    // Typed as in chat: commas or new lines between items, `key: value` for an entry.
    if (await change({ type: "add", items: adding })) setAdding("");
  }
  async function remove() {
    setBusy(true);
    const reply = await askAssistant(listPath(list.id), undefined, "DELETE");
    setBusy(false);
    if (reply.ok) return onDeleted();
    setError(reply.error);
  }

  const entries = list.items.filter(isEntry);
  const plain = list.items.filter(isPlainItem);
  const open = plain.filter((item) => !item.done);
  const done = plain.filter((item) => item.done);
  /** Moves an item one place up or down among those shown with it, by its neighbour's place in the whole list. */
  const move = (group: readonly AssistantListItem[], item: AssistantListItem, by: -1 | 1) => {
    const neighbour = group[group.indexOf(item) + by];
    if (neighbour !== undefined) void change({ type: "move", itemId: item.id, to: list.items.indexOf(neighbour) });
  };
  const label = (item: AssistantListItem) => (isEntry(item) ? item.key : item.text);
  const controls = (group: readonly AssistantListItem[], item: AssistantListItem) => (
    <span className="flex shrink-0 items-center">
      <Button type="button" size="icon" variant="ghost" aria-label={`Move ${label(item)} up`} disabled={busy || group.indexOf(item) === 0} onClick={() => move(group, item, -1)}><ArrowUp aria-hidden className="size-4" /></Button>
      <Button type="button" size="icon" variant="ghost" aria-label={`Move ${label(item)} down`} disabled={busy || group.indexOf(item) === group.length - 1} onClick={() => move(group, item, 1)}><ArrowDown aria-hidden className="size-4" /></Button>
      <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${label(item)}`} disabled={busy} onClick={() => void change({ type: "remove", itemId: item.id })}><X aria-hidden className="size-4" /></Button>
    </span>
  );
  const checkbox = (group: readonly AssistantListItem[], item: Extract<AssistantListItem, { readonly done: boolean }>) => (
    <li key={item.id} className="flex items-center gap-2">
      <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        <input type="checkbox" checked={item.done} disabled={busy} onChange={() => void change({ type: "toggle", itemId: item.id })} className="size-4 shrink-0 accent-primary" />
        <span className={item.done ? "break-words text-muted-foreground line-through" : "break-words"}>{item.text}</span>
      </label>
      {controls(group, item)}
    </li>
  );

  return (
    <article aria-label={list.title} className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-card px-4 py-3">
      <div className="flex flex-col gap-0.5">
        <h2 ref={heading} tabIndex={-1} className="m-0 text-lg font-semibold outline-none">{list.title}</h2>
        <p className="m-0 text-xs text-muted-foreground">List · {listCounts(list)}</p>
      </div>
      {entries.length > 0 && (
        <table aria-label="Entries" className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th scope="col" className="w-1/3 py-1 font-medium">Key</th>
              <th scope="col" className="py-1 font-medium">Value</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={`${entry.id}:${entry.key}:${entry.value}`}>
                <td className="py-1 pr-2"><EntryField label={`Key of ${entry.key}`} value={entry.key} disabled={busy} onSave={(key) => change({ type: "edit", itemId: entry.id, key })} /></td>
                <td className="py-1 pr-2"><EntryField label={`Value of ${entry.key}`} value={entry.value} disabled={busy} onSave={(value) => change({ type: "edit", itemId: entry.id, value })} /></td>
                <td className="py-1">{controls(entries, entry)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open.length > 0 && <ul aria-label="Items" className="m-0 flex list-none flex-col gap-1 p-0">{open.map((item) => checkbox(open, item))}</ul>}
      {done.length > 0 && (
        <section aria-labelledby={`done-${list.id}`} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 id={`done-${list.id}`} className="m-0 text-sm font-medium text-muted-foreground">Done ({done.length})</h3>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void change({ type: "clear" })}>Clear done</Button>
          </div>
          <ul aria-label="Done items" className="m-0 flex list-none flex-col gap-1 p-0">{done.map((item) => checkbox(done, item))}</ul>
        </section>
      )}
      {list.items.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nothing on it yet.</p>}
      <form aria-label="Add to the list" onSubmit={add} className="flex items-end gap-2">
        <Label className="flex-1">Add item<Input value={adding} onChange={(event) => setAdding(event.target.value)} placeholder="milk, eggs — or key: value" /></Label>
        <Button type="submit" variant="outline" disabled={busy || adding.trim() === ""}>Add</Button>
      </form>
      {error && <p role="alert" className="m-0 text-sm text-failed">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {confirming ? (
          <span ref={confirmation} tabIndex={-1} role="group" aria-label={`Delete “${list.title}”?`} className="flex items-center gap-2 text-sm outline-none">
            Delete the list and all its items? This can&apos;t be undone.
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete"}</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
          </span>
        ) : (
          <Button ref={deleteButton} size="sm" variant="ghost" className="text-failed" aria-label={`Delete “${list.title}”…`} onClick={() => setConfirming(true)}>Delete…</Button>
        )}
      </div>
    </article>
  );
}

/** An entry's key or value: saved when it loses focus or on Enter, if it changed; Escape puts it back. */
function EntryField({ label, value, disabled, onSave }: { label: string; value: string; disabled: boolean; onSave: (value: string) => Promise<boolean> }) {
  const [text, setText] = useState(value);
  const save = async () => {
    if (text.trim() === value || (await onSave(text))) return;
    setText(value);
  };
  return (
    <Input
      aria-label={label}
      value={text}
      disabled={disabled}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => void save()}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") setText(value);
      }}
    />
  );
}

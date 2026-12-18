"use client";

import type { AssistantFact } from "@software-factory/foreman";
import { FACT_MAX_LENGTH, FACTS_MAX, FACTS_PRIVACY_NOTE } from "@software-factory/foreman/client";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { askAssistant } from "../../assistant/assistant-request";

const FACTS = "/api/assistant/facts";
const factPath = (factId: string) => `${FACTS}/${encodeURIComponent(factId)}`;
type FactsReply = { readonly facts: readonly AssistantFact[]; readonly factId?: string };
type Loaded = { readonly facts: readonly AssistantFact[] } | { readonly error: string } | undefined;

/**
 * Memory's Facts (spec #266, #260): the short list of facts and standing
 * instructions the owner writes, sent with every Task, in their order. Add,
 * edit, delete and reorder; read from the Assistant's zone when shown, and
 * kept nowhere else. `onCount` hears how many there are whenever that is
 * known, so Forget everything… can tell there is something to forget.
 */
export function AssistantFacts({ onCount }: { readonly onCount?: (count: number) => void } = {}) {
  const [loaded, setLoaded] = useState<Loaded>(undefined);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let current = true;
    void askAssistant<FactsReply>(FACTS).then((reply) => current && setLoaded(reply.ok ? { facts: reply.facts } : { error: reply.error }));
    return () => {
      current = false;
    };
  }, []);

  /** Sends one change; the zone answers with every fact, which the list shows. Resolves with whether it was done. */
  const change = useCallback(async (path: string, body?: unknown, method?: "PATCH" | "DELETE"): Promise<boolean> => {
    setSending(true);
    const reply = await askAssistant<FactsReply>(path, body, method);
    setSending(false);
    if (!reply.ok) {
      setError(reply.error);
      return false;
    }
    setError(null);
    setLoaded({ facts: reply.facts });
    return true;
  }, []);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await change(FACTS, { text })) setText("");
  }

  const facts = loaded && "facts" in loaded ? loaded.facts : undefined;
  const count = facts?.length;
  useEffect(() => {
    if (count !== undefined) onCount?.(count);
  }, [count, onCount]);
  return (
    <section aria-labelledby="facts-heading" className="flex min-w-0 flex-col gap-3 rounded-xl border border-border-subtle bg-card px-3.5 py-3">
      <div className="flex flex-col gap-0.5">
        <h3 id="facts-heading" className="m-0 text-sm font-medium">
          Facts
        </h3>
        <p id="facts-description" className="m-0 text-xs text-muted-foreground">
          Facts and standing instructions you write (&ldquo;my manager is Dana&rdquo;, &ldquo;answer in Hebrew&rdquo;), sent with every Task in this order: at most {FACTS_MAX},{" "}
          {FACT_MAX_LENGTH} characters each. {FACTS_PRIVACY_NOTE} In a chat, <code>remember …</code> adds one, <code>facts</code> lists them and{" "}
          <code>forget fact 3</code> removes one.
        </p>
      </div>
      {loaded === undefined ? (
        <p role="status" className="m-0 text-sm text-muted-foreground">
          Reading your facts…
        </p>
      ) : "error" in loaded ? (
        <p role="alert" className="m-0 text-sm text-failed">
          Couldn&apos;t read your facts: {loaded.error}
        </p>
      ) : facts!.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">No facts yet.</p>
      ) : (
        <ol aria-label="Facts" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {facts!.map((fact, index) => (
            <FactRow key={fact.id} fact={fact} number={index + 1} last={index === facts!.length - 1} disabled={sending} change={change} />
          ))}
        </ol>
      )}
      {error && (
        <p role="alert" className="m-0 text-sm text-failed">
          {error}
        </p>
      )}
      <form onSubmit={add} aria-label="Add a fact" className="flex items-end gap-2">
        <Label className="flex-1">
          New fact
          <Input value={text} maxLength={FACT_MAX_LENGTH} onChange={(event) => setText(event.target.value)} placeholder="The cabin is in Metula" aria-describedby="facts-description" />
        </Label>
        <Button type="submit" disabled={sending || text.trim() === "" || (facts?.length ?? 0) >= FACTS_MAX}>
          Add fact
        </Button>
      </form>
    </section>
  );
}

/** One fact: its number and words, moved up or down, edited in place, or deleted. */
function FactRow({
  fact,
  number,
  last,
  disabled,
  change,
}: {
  fact: AssistantFact;
  number: number;
  last: boolean;
  disabled: boolean;
  change: (path: string, body?: unknown, method?: "PATCH" | "DELETE") => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const path = factPath(fact.id);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing !== undefined && (await change(path, { text: editing }, "PATCH"))) setEditing(undefined);
  }

  return (
    <li aria-label={`Fact ${number}`} className="flex items-center gap-2 rounded-lg border border-border-subtle bg-background px-2.5 py-1.5 text-sm">
      <span aria-hidden className="w-5 shrink-0 font-mono text-xs text-muted-foreground">
        {number}.
      </span>
      {editing === undefined ? (
        <>
          <span className="min-w-0 flex-1 break-words">{fact.text}</span>
          <Button size="icon-xs" variant="ghost" aria-label={`Move fact ${number} up`} disabled={disabled || number === 1} onClick={() => void change(path, { to: number - 2 }, "PATCH")}>
            <ArrowUp aria-hidden />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={`Move fact ${number} down`} disabled={disabled || last} onClick={() => void change(path, { to: number }, "PATCH")}>
            <ArrowDown aria-hidden />
          </Button>
          <Button size="xs" variant="ghost" aria-label={`Edit fact ${number}`} onClick={() => setEditing(fact.text)}>
            Edit
          </Button>
          <Button size="xs" variant="ghost" className="text-failed" aria-label={`Delete fact ${number}`} disabled={disabled} onClick={() => void change(path, undefined, "DELETE")}>
            Delete
          </Button>
        </>
      ) : (
        <form onSubmit={save} aria-label={`Edit fact ${number}`} className="flex min-w-0 flex-1 items-center gap-2">
          <Input aria-label={`Fact ${number}`} value={editing} maxLength={FACT_MAX_LENGTH} onChange={(event) => setEditing(event.target.value)} autoFocus className="flex-1" />
          <Button type="submit" size="xs" disabled={disabled || editing.trim() === ""}>
            Save
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(undefined)}>
            Cancel
          </Button>
        </form>
      )}
    </li>
  );
}

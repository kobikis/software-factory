import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isForemanEventType, type ForemanEvent } from "../events.ts";
import { eventRecord, type EventLog, type EventRecord } from "../ports/event-log.ts";

/**
 * The factory's durable, append-only event log (ADR-0010): one SQLite file
 * (`events.sqlite` in FACTORY_DATA_DIR) through Node's built-in `node:sqlite`.
 * Rows are slim, so the file grows with what happened, not with the size of
 * each Order. The file and its folder are the owner's alone. Nothing reads it
 * to recover: it is history. Rows of event types the factory no longer has
 * (the Assistant's, from before it moved to kobikis/qbot) stay in the file,
 * and `read` passes them by.
 */
export class SqliteEventLog implements EventLog {
  readonly #db: DatabaseSync;
  readonly #insert;

  constructor(options: { readonly path: string }) {
    mkdirSync(dirname(options.path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(options.path);
    chmodSync(options.path, 0o600);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        type TEXT NOT NULL,
        order_id TEXT,
        run_id TEXT,
        ticket_id TEXT,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_by_order ON events (order_id);
    `);
    this.#insert = this.#db.prepare("INSERT INTO events (at, type, order_id, run_id, ticket_id, payload) VALUES (?, ?, ?, ?, ?, ?)");
  }

  async append(event: ForemanEvent): Promise<void> {
    const record = eventRecord(event);
    this.#insert.run(record.at, record.type, record.orderId ?? null, record.runId ?? null, record.ticketId ?? null, JSON.stringify(record.payload));
  }

  async read(): Promise<readonly EventRecord[]> {
    const all = this.#db.prepare("SELECT at, type, order_id, run_id, ticket_id, payload FROM events ORDER BY id").all() as {
      at: string;
      type: string;
      order_id: string | null;
      run_id: string | null;
      ticket_id: string | null;
      payload: string;
    }[];
    const rows = all.filter((row): row is (typeof all)[number] & { type: EventRecord["type"] } => isForemanEventType(row.type));
    return rows.map((row) => ({
      at: row.at,
      type: row.type,
      ...(row.order_id !== null && { orderId: row.order_id }),
      ...(row.run_id !== null && { runId: row.run_id }),
      ...(row.ticket_id !== null && { ticketId: row.ticket_id }),
      payload: JSON.parse(row.payload) as Record<string, unknown>,
    }));
  }

  close(): void {
    this.#db.close();
  }
}

/**
 * Ticket checkouts, kept in the site's database: what an event's guests are
 * counted from, and the record of who bought what. A checkout's status is
 * archival's (`open`, `paid`, `expired`, `canceled`): set when archival says
 * it was paid, and asked again while it is still open.
 */
import type { CarrierPayments, CarrierSql } from "@archival/carrier";
import { HOLD_MINUTES, type HeldCheckout } from "./order.ts";

/** How often a checkout that is still open past its hold is asked about again. */
export const RECHECK_MINUTES = 5;

const SCHEMA: [string][] = [
  [
    `CREATE TABLE IF NOT EXISTS ticket_checkouts (
      id TEXT PRIMARY KEY,
      event TEXT NOT NULL,
      guests INTEGER NOT NULL,
      summary TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      checked_at INTEGER NOT NULL
    )`,
  ],
  ["CREATE INDEX IF NOT EXISTS ticket_checkouts_event ON ticket_checkouts (event)"],
  // The seating and table of a seated event's checkout, by the checkout's id.
  [
    `CREATE TABLE IF NOT EXISTS ticket_seats (
      id TEXT PRIMARY KEY,
      event TEXT NOT NULL,
      seating TEXT NOT NULL,
      table_id TEXT NOT NULL
    )`,
  ],
  ["CREATE INDEX IF NOT EXISTS ticket_seats_event ON ticket_seats (event)"],
];

const ready = new WeakMap<CarrierSql, Promise<unknown>>();

const ensureTable = (sql: CarrierSql): Promise<unknown> => {
  let made = ready.get(sql);
  if (!made) {
    made = sql.transaction(SCHEMA).catch((error) => {
      ready.delete(sql);
      throw error;
    });
    ready.set(sql, made);
  }
  return made;
};

export type NewCheckout = {
  id: string;
  /** The event object's path, e.g. "event/film-studies". */
  event: string;
  guests: number;
  summary: string;
  name: string;
  email: string;
  phone: string;
  /** A seated event's seating ("17:30") and table ("T1"). */
  seat?: { seating: string; table: string };
};

export const recordCheckout = async (sql: CarrierSql, checkout: NewCheckout, now: number = Date.now()) => {
  await ensureTable(sql);
  const statements: [string, ...(string | number)[]][] = [
    [
      `INSERT INTO ticket_checkouts (id, event, guests, summary, name, email, phone, status, created_at, checked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?) ON CONFLICT (id) DO NOTHING`,
      checkout.id,
      checkout.event,
      checkout.guests,
      checkout.summary,
      checkout.name,
      checkout.email,
      checkout.phone,
      now,
      now,
    ],
  ];
  if (checkout.seat) {
    statements.push([
      "INSERT INTO ticket_seats (id, event, seating, table_id) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
      checkout.id,
      checkout.event,
      checkout.seat.seating,
      checkout.seat.table,
    ]);
  }
  await sql.transaction(statements);
};

/** Marks a checkout this carrier recorded as paid; one it never recorded changes nothing. */
export const markPaid = async (sql: CarrierSql, id: string, now: number = Date.now()) => {
  await ensureTable(sql);
  await sql.exec("UPDATE ticket_checkouts SET status = 'paid', checked_at = ? WHERE id = ?", now, id);
};

type Row = {
  id: string;
  status: string;
  guests: number;
  created_at: number;
  checked_at: number;
  seating: string | null;
  table_id: string | null;
};

/** Open past its hold, and not asked about in the last RECHECK_MINUTES. */
export const needsRecheck = (row: Row, now: number): boolean =>
  row.status === "open" &&
  now - row.created_at >= HOLD_MINUTES * 60_000 &&
  now - row.checked_at >= RECHECK_MINUTES * 60_000;

/**
 * Every checkout started for `event`, with the open ones past their hold asked
 * about again. Rejects when the database can't be read; a checkout archival
 * can't answer for keeps the status it had.
 */
export const eventCheckouts = async (
  sql: CarrierSql,
  payments: CarrierPayments,
  event: string,
  now: number = Date.now(),
): Promise<HeldCheckout[]> => {
  await ensureTable(sql);
  const rows = await sql.exec<Row>(
    `SELECT c.id, c.status, c.guests, c.created_at, c.checked_at, s.seating, s.table_id
      FROM ticket_checkouts c LEFT JOIN ticket_seats s ON s.id = c.id
      WHERE c.event = ?`,
    event,
  );
  const stale = rows.filter((row) => needsRecheck(row, now));
  if (stale.length) {
    const answers = await Promise.all(
      stale.map((row) =>
        payments.checkout.get(row.id).then(
          (checkout) => checkout.status,
          (error) => {
            console.error(`Could not look up ticket checkout ${row.id}:`, error);
            return row.status;
          },
        ),
      ),
    );
    stale.forEach((row, index) => {
      row.status = answers[index];
      row.checked_at = now;
    });
    await sql
      .transaction(
        stale.map((row) => [
          "UPDATE ticket_checkouts SET status = ?, checked_at = ? WHERE id = ?",
          row.status,
          row.checked_at,
          row.id,
        ]),
      )
      .catch((error) => console.error("Could not save ticket checkout statuses:", error));
  }
  return rows.map((row) => ({
    status: row.status,
    guests: row.guests,
    createdAt: row.created_at,
    seating: row.seating ?? null,
    table: row.table_id ?? null,
  }));
};

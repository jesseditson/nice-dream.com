/**
 * Holiday Bazaar checkouts, kept in the site's database: what spots are
 * counted from, and the record of who ordered what. A checkout's status is
 * archival's (`open`, `paid`, `expired`, `canceled`): set when archival says
 * it was paid, and asked again while it is still open.
 */
import type { CarrierPayments, CarrierSql } from "@archival/carrier";
import { HOLD_MINUTES, type HeldCheckout } from "./order.ts";

/** How often a checkout that is still open past its hold is asked about again. */
export const RECHECK_MINUTES = 5;

const SCHEMA: [string][] = [
  [
    `CREATE TABLE IF NOT EXISTS bazaar_checkouts (
      id TEXT PRIMARY KEY,
      quantities TEXT NOT NULL,
      summary TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      checked_at INTEGER NOT NULL
    )`,
  ],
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
  /** How many of each item, by name. */
  quantities: Record<string, number>;
  summary: string;
  name: string;
  email: string;
  phone: string;
};

export const recordCheckout = async (sql: CarrierSql, checkout: NewCheckout, now: number = Date.now()) => {
  await ensureTable(sql);
  await sql.exec(
    `INSERT INTO bazaar_checkouts (id, quantities, summary, name, email, phone, status, created_at, checked_at)
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?) ON CONFLICT (id) DO NOTHING`,
    checkout.id,
    JSON.stringify(checkout.quantities),
    checkout.summary,
    checkout.name,
    checkout.email,
    checkout.phone,
    now,
    now,
  );
};

/** Marks a checkout this carrier recorded as paid; one it never recorded changes nothing. */
export const markPaid = async (sql: CarrierSql, id: string, now: number = Date.now()) => {
  await ensureTable(sql);
  await sql.exec("UPDATE bazaar_checkouts SET status = 'paid', checked_at = ? WHERE id = ?", now, id);
};

type Row = { id: string; status: string; quantities: string; created_at: number; checked_at: number };

/** Open past its hold, and not asked about in the last RECHECK_MINUTES. */
export const needsRecheck = (row: Row, now: number): boolean =>
  row.status === "open" &&
  now - row.created_at >= HOLD_MINUTES * 60_000 &&
  now - row.checked_at >= RECHECK_MINUTES * 60_000;

const parseQuantities = (value: string): Record<string, number> => {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] => Number.isInteger(entry[1]) && entry[1] > 0),
    );
  } catch {
    return {};
  }
};

/**
 * Every checkout this carrier started, with the open ones past their hold
 * asked about again. Rejects when the database can't be read; a checkout
 * archival can't answer for keeps the status it had.
 */
export const allCheckouts = async (
  sql: CarrierSql,
  payments: CarrierPayments,
  now: number = Date.now(),
): Promise<HeldCheckout[]> => {
  await ensureTable(sql);
  const rows = await sql.exec<Row>("SELECT id, status, quantities, created_at, checked_at FROM bazaar_checkouts");
  const stale = rows.filter((row) => needsRecheck(row, now));
  if (stale.length) {
    const answers = await Promise.all(
      stale.map((row) =>
        payments.checkout.get(row.id).then(
          (checkout) => checkout.status,
          (error) => {
            console.error(`Could not look up bazaar checkout ${row.id}:`, error);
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
          "UPDATE bazaar_checkouts SET status = ?, checked_at = ? WHERE id = ?",
          row.status,
          row.checked_at,
          row.id,
        ]),
      )
      .catch((error) => console.error("Could not save bazaar checkout statuses:", error));
  }
  return rows.map((row) => ({
    status: row.status,
    createdAt: row.created_at,
    quantities: parseQuantities(row.quantities),
  }));
};

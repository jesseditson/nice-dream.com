/**
 * Seated events: an event with seatings books each order as one party at one
 * table at one seating, by the regular dinner's party sizes. Parties of 1–2
 * take a 2-top, 3–4 a 4-top, and 5 up to dinner.max_party a communal table.
 * Unlike the regular dinner, 2-tops never combine, and a party never moves up
 * to a bigger kind of table.
 *
 * Tables are "T1".."Tn" for the 2-tops, "F1".."Fn" for the 4-tops and
 * "C1".."Cn" for the communal tables, the same at every seating.
 */
import type { DinnerObject, EventObject } from "./archival-objects.d.ts";
import { HOLD_MINUTES, localInstant, localStamp } from "./order.ts";

export type TableKind = "two" | "four" | "communal";

export const TABLE_KINDS: TableKind[] = ["two", "four", "communal"];

const PREFIX: Record<TableKind, string> = { two: "T", four: "F", communal: "C" };

export type Seating = {
  /** "17:30", what the order records. */
  time: string;
  /** When booking for it closes. */
  at: Date;
};

export type Room = {
  seatings: Seating[];
  tables: Record<TableKind, number>;
};

export type PartyRules = {
  maxParty: number;
  /** Null when no party size sees the notice. */
  largePartyMin: number | null;
  largePartyNotice: string;
};

const count = (value: number | null | undefined): number =>
  value != null && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** "17:30" or "5:30" → "17:30"/"05:30"; anything else → null. */
export const normalTime = (value: string | null | undefined): string | null => {
  const match = (value ?? "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, "0")}:${match[2]}`;
};

/** The event's seatings in time order, or null when it isn't a seated event. */
export const readRoom = (event: EventObject): Room | null => {
  const day = localStamp(event.starts)?.slice(0, 10);
  if (!day) return null;
  const times = [...new Set((event.seating ?? []).flatMap((seating) => normalTime(seating.time) ?? []))].sort();
  if (!times.length) return null;
  return {
    seatings: times.map((time) => ({ time, at: localInstant(`${day} ${time}`) })),
    tables: { two: count(event.two_tops), four: count(event.four_tops), communal: count(event.communal_tables) },
  };
};

/** The regular dinner's party sizes; defaults match carriers/reservations. */
export const readPartyRules = (dinner: DinnerObject | null | undefined): PartyRules => {
  const maxParty = count(dinner?.max_party) || 8;
  const largePartyMin = count(dinner?.large_party_min);
  return {
    maxParty,
    largePartyMin: largePartyMin && largePartyMin <= maxParty ? largePartyMin : null,
    largePartyNotice: typeof dinner?.large_party_notice === "string" ? dinner.large_party_notice.trim() : "",
  };
};

export const tableKind = (party: number): TableKind => (party <= 2 ? "two" : party <= 4 ? "four" : "communal");

export const tableIds = (room: Room, kind: TableKind): string[] =>
  Array.from({ length: room.tables[kind] }, (_, index) => `${PREFIX[kind]}${index + 1}`);

/** Whether booking for a seating is still open. */
export const seatingOpen = (seating: Seating, now: Date = new Date()): boolean => now < seating.at;

export type SeatedCheckout = {
  status: string;
  createdAt: number;
  seating?: string | null;
  table?: string | null;
};

/** Whether a checkout still holds its table: paid, or started within HOLD_MINUTES. */
export const holdsTable = (checkout: SeatedCheckout, now: number = Date.now()): boolean => {
  if (checkout.status === "paid") return true;
  const age = now - checkout.createdAt;
  return checkout.status === "open" && age >= 0 && age < HOLD_MINUTES * 60_000;
};

/** Tables held at `time`. */
export const tablesTaken = (checkouts: SeatedCheckout[], time: string, now: number = Date.now()): Set<string> =>
  new Set(
    checkouts.flatMap((checkout) =>
      checkout.seating === time && checkout.table && holdsTable(checkout, now) ? [checkout.table] : [],
    ),
  );

/** The first free table of `kind`, or null when that kind is full. */
export const assignTable = (room: Room, kind: TableKind, taken: Set<string>): string | null =>
  tableIds(room, kind).find((id) => !taken.has(id)) ?? null;

export type SeatingAvailability = {
  time: string;
  open: boolean;
  /** Free tables of each kind; all 0 once the seating has closed. */
  free: Record<TableKind, number>;
};

export const availability = (room: Room, checkouts: SeatedCheckout[], now: Date = new Date()): SeatingAvailability[] =>
  room.seatings.map((seating) => {
    const open = seatingOpen(seating, now);
    const taken = tablesTaken(checkouts, seating.time, now.getTime());
    const free = { two: 0, four: 0, communal: 0 };
    if (open) {
      for (const kind of TABLE_KINDS) free[kind] = tableIds(room, kind).filter((id) => !taken.has(id)).length;
    }
    return { time: seating.time, open, free };
  });

/** "17:30" → "5:30pm". */
export const formatTime = (time: string): string => {
  const [hours, minutes] = time.split(":").map(Number);
  const suffix = hours < 12 ? "am" : "pm";
  const hour = hours % 12 || 12;
  return `${hour}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}${suffix}`;
};

export const partyRefusal = (party: number, rules: PartyRules): string | null =>
  party > rules.maxParty ? `We seat parties of up to ${rules.maxParty} online — email us for a bigger group.` : null;

export const fullRefusal = (party: number, time: string): string =>
  `The ${formatTime(time)} seating has no more tables for a party of ${party}. Try the other seating, or a different party size.`;

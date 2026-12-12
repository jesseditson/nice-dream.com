/**
 * What the Holiday Bazaar sells online, read from the holiday_bazaar object,
 * and the pure rules the carrier decides an order with.
 */
import type { CarrierCheckoutItem } from "@archival/carrier";
import type { HolidayBazaarObject } from "./archival-objects.d.ts";

export const TIMEZONE = "America/Los_Angeles";

const LISTS = ["all_day", "happening"] as const;

/**
 * Something with a name and a price. `key` is its list and position, e.g.
 * "happening.2", which is how the page names it.
 */
export type Item = { key: string; name: string; price: number; variantId: string; spots: number | null };

export type Menu = { items: Item[]; maxPerItem: number };

export type Line = { item: Item; quantity: number };

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";

const positive = (value: number | null | undefined): number =>
  value != null && Number.isFinite(value) && value > 0 ? value : 0;

export const readMenu = (bazaar: HolidayBazaarObject): Menu => ({
  items: LISTS.flatMap((list) =>
    (bazaar[list] ?? []).flatMap((entry, index): Item[] => {
      const name = text("title" in entry ? entry.title : entry.name);
      const price = positive(entry.price);
      if (!name || !price) return [];
      const spots = Math.floor(positive(entry.spots));
      return [{ key: `${list}.${index}`, name, price, variantId: text(entry.variant_id), spots: spots || null }];
    }),
  ),
  maxPerItem: bazaar.max_per_item != null && bazaar.max_per_item >= 1 ? Math.floor(bazaar.max_per_item) : 10,
});

/** A `date` field, however archival wrote it, as `"YYYY-MM-DD HH:MM"` restaurant time. */
export const localStamp = (value: string | null | undefined): string | null => {
  const match = (value ?? "").match(/(\d{4}-\d{2}-\d{2})(?:[T\s]+(\d{1,2}):(\d{2}))?/);
  if (!match) return null;
  return `${match[1]} ${(match[2] ?? "00").padStart(2, "0")}:${match[3] ?? "00"}`;
};

const offsetMinutes = (timezone: string, at: Date): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
  return Math.round((wall - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
};

/** `"2026-12-24 08:00"` restaurant time → that instant. */
export const localInstant = (stamp: string, timezone: string = TIMEZONE): Date => {
  const [date, time] = stamp.split(" ");
  const [year, month, day] = date.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  const wall = Date.UTC(year, month - 1, day, hours, minutes);
  const guess = wall - offsetMinutes(timezone, new Date(wall)) * 60_000;
  return new Date(wall - offsetMinutes(timezone, new Date(guess)) * 60_000);
};

/** When online orders stop: orders_close, or the bazaar's opening when that is blank. */
export const ordersClose = (bazaar: HolidayBazaarObject): string | null =>
  localStamp(bazaar.orders_close) ?? localStamp(bazaar.starts);

export const isOnSale = (bazaar: HolidayBazaarObject, now: Date = new Date()): boolean => {
  const stamp = ordersClose(bazaar);
  return stamp != null && now < localInstant(stamp);
};

/**
 * `fields.items` is `[{ key, name, quantity }]`. The name must still be the
 * one at that key, so an order placed from a page that has since changed is
 * refused rather than charged for something else.
 */
export const parseLines = (fields: Record<string, unknown>, menu: Menu): Line[] | { error: string } => {
  const entries = Array.isArray(fields.items) ? fields.items : [];
  const lines: Line[] = [];
  for (const entry of entries) {
    const { key, name, quantity } = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const count = Number(quantity);
    if (!Number.isInteger(count) || count < 0 || count > menu.maxPerItem) {
      return { error: `Up to ${menu.maxPerItem} of each per order.` };
    }
    if (!count) continue;
    const item = menu.items.find((candidate) => candidate.key === text(key));
    if (!item || item.name !== text(name) || lines.some((line) => line.item === item)) {
      return { error: "Something on this page has changed — refresh it and try again." };
    }
    lines.push({ item, quantity: count });
  }
  if (!lines.length) return { error: "Your order is empty." };
  return lines;
};

/** How long a checkout that hasn't been paid yet holds what's in it. */
export const HOLD_MINUTES = 20;

export type HeldCheckout = { status: string; createdAt: number; quantities: Record<string, number> };

/** How many of each item, by name, paid checkouts and ones started within HOLD_MINUTES hold. */
export const quantitiesHeld = (checkouts: HeldCheckout[], now: number = Date.now()): Record<string, number> => {
  const held: Record<string, number> = {};
  for (const checkout of checkouts) {
    const age = now - checkout.createdAt;
    const holding = checkout.status === "open" && age >= 0 && age < HOLD_MINUTES * 60_000;
    if (checkout.status !== "paid" && !holding) continue;
    for (const [name, quantity] of Object.entries(checkout.quantities)) held[name] = (held[name] ?? 0) + quantity;
  }
  return held;
};

/** What's left of each item with spots, by key. */
export const spotsLeft = (menu: Menu, held: Record<string, number>): Record<string, number> =>
  Object.fromEntries(
    menu.items.flatMap((item) => (item.spots == null ? [] : [[item.key, Math.max(0, item.spots - (held[item.name] ?? 0))]])),
  );

/** Why `lines` can't be had with `left` remaining, or null when they can. */
export const spotsRefusal = (lines: Line[], left: Record<string, number>): string | null => {
  for (const { item, quantity } of lines) {
    const remaining = left[item.key];
    if (remaining == null || quantity <= remaining) continue;
    return remaining === 0 ? `${item.name} is sold out.` : `Only ${remaining} left of ${item.name}.`;
  }
  return null;
};

/** The quantities in an order by item name, as they are kept with its checkout. */
export const quantitiesOf = (lines: Line[]): Record<string, number> =>
  Object.fromEntries(lines.map(({ item, quantity }) => [item.name, quantity]));

const cents = (dollars: number): number => Math.round(dollars * 100);

/** How long a checkout line's note can be. */
const NOTE_LENGTH = 500;

/**
 * The checkout's lines: variants where set, lines at the page's price
 * otherwise. `note` rides on the first line, where the provider shows it on
 * the order.
 */
export const checkoutItems = (lines: Line[], note = ""): CarrierCheckoutItem[] => {
  const items = lines.map(({ item, quantity }): CarrierCheckoutItem =>
    item.variantId ? { variant: item.variantId, quantity } : { name: item.name, amount: cents(item.price), quantity },
  );
  if (note && items.length) items[0] = { ...items[0], note: note.slice(0, NOTE_LENGTH) };
  return items;
};

/** e.g. "2 × Gingerbread House Kit, 1 × Tamalada". */
export const describeLines = (lines: Line[]): string =>
  lines.map(({ item, quantity }) => `${quantity} × ${item.name}`).join(", ");

export const e164 = (value: string): string | null => {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+") && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
};

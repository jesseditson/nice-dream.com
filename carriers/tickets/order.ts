/**
 * What an event's ticket order can hold, read from the event object, and the
 * pure rules the carrier decides an order with.
 */
import type { CarrierCheckoutItem } from "@archival/carrier";
import type { EventObject } from "./archival-objects.d.ts";

export const TIMEZONE = "America/Los_Angeles";

/** A ticket is only sold once it has a name and a price, since the page shows both. */
export type Ticket = { name: string; price: number; variantId: string; available: boolean; addOn: boolean };

export type Menu = {
  tickets: Ticket[];
  maxPerTicket: number;
  /** Null when the event takes any number of guests. */
  maxGuests: number | null;
  /** Whether the order asks for a tip. */
  tips: boolean;
};

/** How many of each ticket, by its position in event.ticket, and the tip in dollars. */
export type Selection = { tickets: number[]; tip: number };

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";

export const readMenu = (event: EventObject): Menu => ({
  tickets: (event.ticket ?? []).map((ticket) => {
    const name = text(ticket.name);
    const price = ticket.price != null && Number.isFinite(ticket.price) && ticket.price > 0 ? ticket.price : 0;
    return {
      name,
      price,
      variantId: text(ticket.variant_id),
      available: name !== "" && price > 0,
      addOn: ticket.add_on === true,
    };
  }),
  maxPerTicket:
    event.max_per_ticket != null && event.max_per_ticket >= 1 ? Math.floor(event.max_per_ticket) : 10,
  maxGuests: event.max_guests != null && event.max_guests >= 1 ? Math.floor(event.max_guests) : null,
  tips: event.tips === true,
});

/** `"event/film-studies"` or `"film-studies"` → that event. */
export const findEvent = (events: EventObject[], slug: string): EventObject | null => {
  const name = slug.trim().replace(/^\/?event\//, "");
  if (!name || name.includes("/")) return null;
  return events.find((event) => event.path === `event/${name}`) ?? null;
};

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

/** `"2026-12-01 18:00"` restaurant time → that instant. */
export const localInstant = (stamp: string, timezone: string = TIMEZONE): Date => {
  const [date, time] = stamp.split(" ");
  const [year, month, day] = date.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  const wall = Date.UTC(year, month - 1, day, hours, minutes);
  const guess = wall - offsetMinutes(timezone, new Date(wall)) * 60_000;
  return new Date(wall - offsetMinutes(timezone, new Date(guess)) * 60_000);
};

/** Whether online tickets are still sold for an event: until it starts. */
export const isOnSale = (event: EventObject, now: Date = new Date()): boolean => {
  const stamp = localStamp(event.starts);
  return stamp != null && now < localInstant(stamp);
};

/** The tickets' total at the page's prices, in dollars. */
const subtotal = (menu: Menu, tickets: number[]): number =>
  tickets.reduce((sum, count, index) => sum + count * (menu.tickets[index]?.price ?? 0), 0);

export const parseSelection = (fields: Record<string, unknown>, menu: Menu): Selection | { error: string } => {
  const counts = fields.tickets && typeof fields.tickets === "object" ? (fields.tickets as Record<string, unknown>) : {};
  const tickets = menu.tickets.map(() => 0);
  for (const [key, value] of Object.entries(counts)) {
    const index = Number(key);
    const count = Number(value);
    if (!Number.isInteger(count) || count < 0 || count > menu.maxPerTicket) {
      return { error: `Up to ${menu.maxPerTicket} of each ticket per order.` };
    }
    if (!count) continue;
    if (!Number.isInteger(index) || !menu.tickets[index]?.available) {
      return { error: "That ticket isn't on offer any more — refresh the page and try again." };
    }
    tickets[index] = count;
  }
  if (!tickets.some((count, index) => count > 0 && !menu.tickets[index].addOn)) {
    return { error: tickets.some((count) => count > 0) ? "Add a ticket for each guest too." : "Pick at least one ticket." };
  }
  let tip = 0;
  if (menu.tips && fields.tip != null && fields.tip !== "") {
    const amount = Number(typeof fields.tip === "string" ? fields.tip.replace(/[$,\s]/g, "") : fields.tip);
    if (!Number.isFinite(amount) || amount < 0) return { error: "That tip doesn't look right." };
    tip = Math.round(amount * 100) / 100;
    if (tip > subtotal(menu, tickets)) return { error: "That tip is more than the order — check the amount and try again." };
  }
  return { tickets, tip };
};

/** Guests in the order: every ticket but the add-ons. */
export const guestCount = (menu: Menu, selection: Selection): number =>
  selection.tickets.reduce((sum, count, index) => (menu.tickets[index]?.addOn ? sum : sum + count), 0);

/** How long a checkout that hasn't been paid yet keeps its spots. */
export const HOLD_MINUTES = 20;

export type HeldCheckout = {
  status: string;
  guests: number;
  createdAt: number;
  /** A seated event's seating and table; null otherwise. */
  seating?: string | null;
  table?: string | null;
};

/** Guests with a spot: paid checkouts, and checkouts started within HOLD_MINUTES. */
export const guestsHeld = (checkouts: HeldCheckout[], now: number = Date.now()): number =>
  checkouts.reduce((sum, checkout) => {
    const age = now - checkout.createdAt;
    const holding = checkout.status === "open" && age >= 0 && age < HOLD_MINUTES * 60_000;
    return checkout.status === "paid" || holding ? sum + checkout.guests : sum;
  }, 0);

export const spotsLeft = (menu: Menu, taken: number): number | null =>
  menu.maxGuests == null ? null : Math.max(0, menu.maxGuests - taken);

export const spotsRefusal = (left: number): string =>
  left === 0
    ? "We're sold out for this event!"
    : `Only ${left} ticket${left === 1 ? "" : "s"} left.`;

const cents = (dollars: number): number => Math.round(dollars * 100);

/** How long a checkout line's note can be. */
const NOTE_LENGTH = 500;

/**
 * The checkout's lines: variants where set, lines at the page's price
 * otherwise. `note` rides on the first line, where the provider shows it on
 * the order.
 */
export const checkoutItems = (menu: Menu, selection: Selection, note = ""): CarrierCheckoutItem[] => {
  const items: CarrierCheckoutItem[] = [];
  menu.tickets.forEach((ticket, index) => {
    const quantity = selection.tickets[index] ?? 0;
    if (!quantity || !ticket.available) return;
    items.push(
      ticket.variantId
        ? { variant: ticket.variantId, quantity }
        : { name: ticket.name, amount: cents(ticket.price), quantity },
    );
  });
  if (selection.tip > 0) items.push({ name: "Tip", amount: cents(selection.tip), quantity: 1, taxExempt: true });
  if (note && items.length) items[0] = { ...items[0], note: note.slice(0, NOTE_LENGTH) };
  return items;
};

const formatDollars = (amount: number): string =>
  Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`;

/** e.g. "2 Admissions, 1 Student, 1 Sake Bottle, $32 tip". */
export const describeSelection = (menu: Menu, selection: Selection): string =>
  [
    ...menu.tickets.flatMap((ticket, index) => {
      const quantity = selection.tickets[index] ?? 0;
      return quantity ? [`${quantity} ${ticket.name}${quantity === 1 ? "" : "s"}`] : [];
    }),
    ...(selection.tip > 0 ? [`${formatDollars(selection.tip)} tip`] : []),
  ].join(", ");

export const e164 = (value: string): string | null => {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+") && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
};

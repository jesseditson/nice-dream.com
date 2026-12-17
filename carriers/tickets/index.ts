/**
 * Event tickets — https://<site>/carriers/tickets
 *
 *   GET ?event=  whether the event is on sale, and how many guests it can
 *                still take (`spots_left`, null without a limit). A seated
 *                event also answers `seatings` (each one's time, whether it is
 *                open and its free tables of each kind) and `party` (the
 *                dinner's max_party, large_party_min and large_party_notice)
 *   POST (JSON)  { event: "film-studies", tickets: { <ticket index>: quantity },
 *                  name, email, phone, seating?: "17:30" } — starts a checkout
 *                in the site's connected payment account and answers with its
 *                URL
 *
 * A seated event (one with [event.seating], see tables.ts) books each order as
 * one party at one table: the tickets are the party, and the checkout holds a
 * table of the party's kind at the seating it picked, instead of counting
 * against max_guests.
 *
 * The tickets live on the event object. Each checkout is kept in the site's
 * database with the guest's details, and each ticket but an add-on is one guest: paid
 * checkouts, and ones started in the last HOLD_MINUTES, are counted against
 * event.max_guests before a checkout starts.
 *
 * Anything the guest can fix comes back as `{ ok: false, error }` with a 200 so
 * the form can show it.
 */
import type {
  Carrier,
  CarrierCheckoutPaid,
  CarrierJsonValue,
  CarrierOutOfStockError,
  CarrierSite,
} from "@archival/carrier";
import { eventCheckouts, markPaid, recordCheckout } from "./checkouts.ts";
import {
  type Menu,
  checkoutItems,
  describeSelection,
  e164,
  findEvent,
  guestCount,
  guestsHeld,
  isOnSale,
  localStamp,
  parseSelection,
  readMenu,
  spotsLeft,
  spotsRefusal,
} from "./order.ts";
import {
  type Room,
  assignTable,
  availability,
  formatTime,
  fullRefusal,
  partyRefusal,
  readPartyRules,
  readRoom,
  seatingOpen,
  tableKind,
  tablesTaken,
} from "./tables.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTACT_EMAIL = "hello@nice-dream.com";

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";

type Reply = { [key: string]: CarrierJsonValue };

const refuse = (error: string): Reply => ({ ok: false, error });

/** Spots the event has left, null without a limit; throws when the database can't be read. */
const remainingSpots = async (site: CarrierSite, menu: Menu, event: string): Promise<number | null> => {
  if (menu.maxGuests == null) return null;
  return spotsLeft(menu, guestsHeld(await eventCheckouts(site.sql, site.payments, event)));
};

/** A seated event's seatings and party rules, as GET answers them; seatings is null when the database can't be read. */
const seatedState = async (
  site: CarrierSite,
  room: Room,
  rules: ReturnType<typeof readPartyRules>,
  event: string,
): Promise<Reply> => {
  const seatings = await eventCheckouts(site.sql, site.payments, event).then(
    (checkouts) => availability(room, checkouts),
    (error) => {
      console.error("Could not read held tables:", error);
      return null;
    },
  );
  return {
    seatings:
      seatings &&
      seatings.map((seating) => ({
        time: seating.time,
        label: formatTime(seating.time),
        open: seating.open,
        free: seating.free,
      })),
    party: { max: rules.maxParty, large_min: rules.largePartyMin, large_notice: rules.largePartyNotice },
  };
};

/** 144 random bits, URL-safe. */
const randomToken = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const outOfStock = (error: unknown): string[] => {
  const short = (error as Partial<CarrierOutOfStockError> | null)?.outOfStock;
  return Array.isArray(short) ? short : [];
};

const carrier: Carrier = async (params, body, objects, site) => {
  const fields =
    body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;

  const event = findEvent(objects.event ?? [], text(fields ? fields.event : params.get("event")));
  if (!event || !localStamp(event.starts)) {
    return refuse("We couldn't find that event — refresh the page and try again.");
  }
  const menu = readMenu(event);
  const room = readRoom(event);
  const rules = readPartyRules(objects.dinner);
  const selling =
    (room ? room.seatings.some((seating) => seatingOpen(seating)) : isOnSale(event)) &&
    menu.tickets.some((ticket) => ticket.available);

  if (!fields) {
    if (room) return { ok: true, on_sale: selling, ...(await seatedState(site, room, rules, event.path)) };
    const left = selling
      ? await remainingSpots(site, menu, event.path).catch((error) => {
          console.error("Could not count ticket holders:", error);
          return null;
        })
      : null;
    return { ok: true, on_sale: selling, max_guests: menu.maxGuests, spots_left: left };
  }

  if (!selling) return refuse("Online tickets for this event are closed.");

  const selection = parseSelection(fields, menu);
  if ("error" in selection) return refuse(selection.error);

  const name = text(fields.name);
  if (!name) return refuse("Please tell us your name.");
  const email = text(fields.email);
  if (!EMAIL_RE.test(email)) return refuse("That email address doesn't look right.");
  const phone = e164(text(fields.phone));
  if (!phone) return refuse("That phone number doesn't look right.");

  const guests = guestCount(menu, selection);
  let seat: { seating: string; table: string } | undefined;
  if (room) {
    const refusal = partyRefusal(guests, rules);
    if (refusal) return refuse(refusal);
    const seating = room.seatings.find((entry) => entry.time === text(fields.seating));
    if (!seating) return refuse("Pick a seating.");
    if (!seatingOpen(seating)) return refuse(`Online booking for the ${formatTime(seating.time)} seating is closed.`);
    let table: string | null;
    try {
      table = assignTable(
        room,
        tableKind(guests),
        tablesTaken(await eventCheckouts(site.sql, site.payments, event.path), seating.time),
      );
    } catch (error) {
      console.error("Could not read held tables:", error);
      return refuse("We couldn't check which tables are free — please try again in a moment.");
    }
    if (!table) {
      return { ...refuse(fullRefusal(guests, seating.time)), ...(await seatedState(site, room, rules, event.path)) };
    }
    seat = { seating: seating.time, table };
  } else if (menu.maxGuests != null) {
    let left: number | null;
    try {
      left = await remainingSpots(site, menu, event.path);
    } catch (error) {
      console.error("Could not count ticket holders:", error);
      return refuse("We couldn't check how many spots are left — please try again in a moment.");
    }
    if (left != null && guests > left) return { ...refuse(spotsRefusal(left)), spots_left: left };
  }

  const title = text(event.title) || "Event";
  const summary = [
    describeSelection(menu, selection),
    seat && `${formatTime(seat.seating)} seating, table ${seat.table}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const siteUrl = site.url.replace(/\/+$/, "");
  const page = `/${event.path}`;
  const token = randomToken();

  let checkout: { id: string; url: string };
  try {
    checkout = await site.payments.checkout.create({
      items: checkoutItems(
        menu,
        selection,
        [title, name, phone, seat && `${formatTime(seat.seating)} · ${seat.table}`].filter(Boolean).join(" · "),
      ),
      successUrl: `${siteUrl}${page}?paid=${encodeURIComponent(token)}`,
      cancelUrl: `${siteUrl}${page}`,
      customerEmail: email,
      metadata: {
        event: title.slice(0, 255),
        guest: name.slice(0, 255),
        phone,
        order: summary.slice(0, 255),
        ...(selection.tip > 0 ? { tip: selection.tip.toFixed(2) } : {}),
        ...(seat ? { seating: seat.seating, table: seat.table } : {}),
      },
      idempotencyKey: token,
    });
  } catch (error) {
    if (outOfStock(error).length) return { ...refuse(spotsRefusal(0)), spots_left: 0 };
    console.error("Could not start a ticket checkout:", error);
    return refuse(`We couldn't start checkout just now — please try again, or email us at ${CONTACT_EMAIL}.`);
  }

  try {
    await recordCheckout(site.sql, { id: checkout.id, event: event.path, guests, summary, name, email, phone, seat });
  } catch (error) {
    console.error(`Could not record ticket checkout ${checkout.id}:`, error);
  }

  return { ok: true, checkout_url: checkout.url };
};

export const paid: CarrierCheckoutPaid = async (checkout, _objects, site) => {
  await markPaid(site.sql, checkout.id);
};

export default carrier;

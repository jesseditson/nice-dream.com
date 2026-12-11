/**
 * Event tickets — https://<site>/carriers/tickets
 *
 *   GET ?event=  whether the event is on sale, and how many guests it can
 *                still take (`spots_left`, null without a limit)
 *   POST (JSON)  { event: "film-studies", tickets: { <ticket index>: quantity },
 *                  name, email, phone } — starts a checkout in the site's
 *                connected payment account and answers with its URL
 *
 * The tickets live on the event object. Each checkout is kept in the site's
 * database with the guest's details, and each ticket is one guest: paid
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
  guestsHeld,
  isOnSale,
  localStamp,
  parseSelection,
  readMenu,
  spotsLeft,
  spotsRefusal,
  ticketCount,
} from "./order.ts";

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
  const selling = isOnSale(event) && menu.tickets.some((ticket) => ticket.available);

  if (!fields) {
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

  const guests = ticketCount(selection);
  if (menu.maxGuests != null) {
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
  const summary = describeSelection(menu, selection);
  const siteUrl = site.url.replace(/\/+$/, "");
  const page = `/${event.path}`;
  const token = randomToken();

  let checkout: { id: string; url: string };
  try {
    checkout = await site.payments.checkout.create({
      items: checkoutItems(menu, selection, [title, name, phone].join(" · ")),
      successUrl: `${siteUrl}${page}?paid=${encodeURIComponent(token)}`,
      cancelUrl: `${siteUrl}${page}`,
      customerEmail: email,
      metadata: { event: title.slice(0, 255), guest: name.slice(0, 255), phone, order: summary.slice(0, 255) },
      idempotencyKey: token,
    });
  } catch (error) {
    if (outOfStock(error).length) return { ...refuse(spotsRefusal(0)), spots_left: 0 };
    console.error("Could not start a ticket checkout:", error);
    return refuse(`We couldn't start checkout just now — please try again, or email us at ${CONTACT_EMAIL}.`);
  }

  try {
    await recordCheckout(site.sql, { id: checkout.id, event: event.path, guests, summary, name, email, phone });
  } catch (error) {
    console.error(`Could not record ticket checkout ${checkout.id}:`, error);
  }

  return { ok: true, checkout_url: checkout.url };
};

export const paid: CarrierCheckoutPaid = async (checkout, _objects, site) => {
  await markPaid(site.sql, checkout.id);
};

export default carrier;

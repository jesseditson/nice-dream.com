/**
 * Holiday Bazaar orders — https://<site>/carriers/bazaar
 *
 *   GET          whether orders are open, and what's left of each item with
 *                spots (`left`, by item key)
 *   POST (JSON)  { items: [{ key: "happening.2", name, quantity }], name,
 *                  email, phone } — starts a checkout in the site's connected
 *                payment account and answers with its URL
 *
 * What's for sale is everything with a name and a price on the
 * holiday_bazaar object. Each checkout is kept in the site's database with
 * the buyer's details: paid checkouts, and ones started in the last
 * HOLD_MINUTES, are counted against an item's spots before a checkout starts.
 *
 * Anything the buyer can fix comes back as `{ ok: false, error }` with a 200 so
 * the page can show it.
 */
import type {
  Carrier,
  CarrierCheckoutPaid,
  CarrierJsonValue,
  CarrierOutOfStockError,
  CarrierSite,
} from "@archival/carrier";
import { allCheckouts, markPaid, recordCheckout } from "./checkouts.ts";
import {
  type Line,
  type Menu,
  checkoutItems,
  describeLines,
  e164,
  isOnSale,
  parseLines,
  quantitiesHeld,
  quantitiesOf,
  readMenu,
  spotsLeft,
  spotsRefusal,
} from "./order.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTACT_EMAIL = "hello@nice-dream.com";
const PAGE = "/holiday-bazaar";

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";

type Reply = { [key: string]: CarrierJsonValue };

const refuse = (error: string): Reply => ({ ok: false, error });

/** What's left of each item with spots; throws when the database can't be read. */
const remaining = async (site: CarrierSite, menu: Menu): Promise<Record<string, number>> => {
  if (!menu.items.some((item) => item.spots != null)) return {};
  return spotsLeft(menu, quantitiesHeld(await allCheckouts(site.sql, site.payments)));
};

/** 144 random bits, URL-safe. */
const randomToken = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** The names of the lines a refused checkout was short of. */
const outOfStock = (error: unknown, lines: Line[]): string[] => {
  const short = (error as Partial<CarrierOutOfStockError> | null)?.outOfStock;
  if (!Array.isArray(short)) return [];
  return lines.filter(({ item }) => item.variantId && short.includes(item.variantId)).map(({ item }) => item.name);
};

const carrier: Carrier = async (_params, body, objects, site) => {
  const fields =
    body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;

  const bazaar = objects.holiday_bazaar;
  const menu = readMenu(bazaar);
  const selling = isOnSale(bazaar) && menu.items.length > 0;

  if (!fields) {
    const left = selling
      ? await remaining(site, menu).catch((error) => {
          console.error("Could not count bazaar orders:", error);
          return {};
        })
      : {};
    return { ok: true, on_sale: selling, left };
  }

  if (!selling) return refuse("Online orders for the bazaar are closed — come see us on the day!");

  const lines = parseLines(fields, menu);
  if ("error" in lines) return refuse(lines.error);

  const name = text(fields.name);
  if (!name) return refuse("Please tell us your name.");
  const email = text(fields.email);
  if (!EMAIL_RE.test(email)) return refuse("That email address doesn't look right.");
  const phone = e164(text(fields.phone));
  if (!phone) return refuse("That phone number doesn't look right.");

  if (lines.some(({ item }) => item.spots != null)) {
    let left: Record<string, number>;
    try {
      left = await remaining(site, menu);
    } catch (error) {
      console.error("Could not count bazaar orders:", error);
      return refuse("We couldn't check what's left — please try again in a moment.");
    }
    const refusal = spotsRefusal(lines, left);
    if (refusal) return { ...refuse(refusal), left };
  }

  const title = text(bazaar.title) || "Holiday Bazaar";
  const summary = describeLines(lines);
  const siteUrl = site.url.replace(/\/+$/, "");
  const token = randomToken();

  let checkout: { id: string; url: string };
  try {
    checkout = await site.payments.checkout.create({
      items: checkoutItems(lines, [title, name, phone].join(" · ")),
      successUrl: `${siteUrl}${PAGE}?paid=${encodeURIComponent(token)}`,
      cancelUrl: `${siteUrl}${PAGE}`,
      customerEmail: email,
      metadata: { event: title.slice(0, 255), guest: name.slice(0, 255), phone, order: summary.slice(0, 255) },
      idempotencyKey: token,
    });
  } catch (error) {
    const short = outOfStock(error, lines);
    if (short.length) return refuse(`${short.join(" and ")} ${short.length === 1 ? "is" : "are"} sold out.`);
    console.error("Could not start a bazaar checkout:", error);
    return refuse(`We couldn't start checkout just now — please try again, or email us at ${CONTACT_EMAIL}.`);
  }

  try {
    await recordCheckout(site.sql, { id: checkout.id, quantities: quantitiesOf(lines), summary, name, email, phone });
  } catch (error) {
    console.error(`Could not record bazaar checkout ${checkout.id}:`, error);
  }

  return { ok: true, checkout_url: checkout.url };
};

export const paid: CarrierCheckoutPaid = async (checkout, _objects, site) => {
  await markPaid(site.sql, checkout.id);
};

export default carrier;

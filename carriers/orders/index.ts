/**
 * Online ordering for pickup — https://<site>/carriers/orders
 *
 *   GET           the menus, live from Square, with what's sold out, the pickup
 *                 times on offer and what the card form needs to start
 *   POST (JSON)   { action: "quote", items } — prices a cart, tax included
 *                 { action: "pay", items, date, time, name, email, tip_cents,
 *                   expected_total_cents, source_id, verification_token, key }
 *                 — creates the order in Square and charges for it
 *
 * The menu, prices, options, sold out, stock and pickup hours all come from
 * Square; the online_order object holds what Square doesn't (pause, closures,
 * option limits, copy). The Square access token is the dinner object's.
 *
 * Anything the customer can fix comes back as `{ ok: false, error }` with a
 * 200 so the page can show it; only a misconfigured site throws.
 */
import type { Carrier, CarrierJsonValue } from "@archival/carrier";
import type { OnlineOrderObject } from "./archival-objects.d.ts";
import { confirmationEmail, sendConfirmation } from "./email.ts";
import {
  buildMenus,
  type CatalogObject,
  cartMenus,
  checkCart,
  type Extra,
  lineName,
  type Item,
  type Menu,
  optionsSummary,
  type OptionSetting,
  orderLineItems,
  type PricedLine,
  tracksStock,
} from "./menu.ts";
import {
  type Closure,
  dateLabel,
  isDate,
  localInstant,
  parseClock,
  pickupDays,
  type PickupRules,
  slotOpen,
  clockLabel,
  hoursLabel,
  upcomingClosures,
} from "./pickup.ts";
import {
  applicationIdFor,
  calculateOrder,
  cancelOrder,
  createOrder,
  createPayment,
  declineMessage,
  fetchCatalog,
  type OrderDraft,
  stockCounts,
  SquareError,
} from "./square.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const REPLY_TO = "hello@nice-dream.com";
const ADDRESS = "The kitchen at Nice Dream, 56778 Twenty-Nine Palms Hwy, Yucca Valley";
const ORDER_SOURCE = "nice-dream.com";
/** How long the menu a GET answers with is reused; orders always read Square fresh. */
const MENU_CACHE_MS = 30_000;

type Reply = { [key: string]: CarrierJsonValue };

const refuse = (error: string, extra: Reply = {}): Reply => ({ ok: false, error, ...extra });

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";

const whole = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
};

type Config = {
  paused: boolean;
  closedMessage: string;
  instructions: string;
  rules: PickupRules;
  tips: number[];
  emailSubject: string;
  emailFrom: string;
  locationId: string;
  applicationId: string;
  menuIds: string[];
  menuLabels: Map<string, string>;
  itemCopy: ItemCopy[];
  extras: { item: string; menu: string }[];
  settings: OptionSetting[];
  ticketMinutes: number;
};

type ItemCopy = { item: string; name: string; subtitle: string; card: string };

const positive = (value: number | null | undefined, fallback: number): number =>
  value != null && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;

const readConfig = (order: OnlineOrderObject): Config => ({
  paused: order.paused === true,
  closedMessage: text(order.closed_message) || "Online ordering is closed right now.",
  instructions: text(order.pickup_instructions),
  rules: {
    slotMinutes: positive(order.slot_minutes, 15) || 15,
    prepMinutes: positive(order.prep_minutes, 15),
    aheadDays: positive(order.order_ahead_days, 7),
    closures: (order.closures ?? []).flatMap((closure): Closure[] => {
      const date = text(closure.date);
      if (!isDate(date)) return [];
      return [
        {
          date,
          from: parseClock(closure.from),
          until: parseClock(closure.until),
          menu: text(closure.menu),
          label: text(closure.label),
        },
      ];
    }),
  },
  tips: text(order.tip_percents)
    .split(/[\s,]+/)
    .map((value) => Number(value.replace("%", "")))
    .filter((value) => Number.isFinite(value) && value > 0 && value <= 100),
  emailSubject: text(order.email_subject),
  emailFrom: text(order.email_from),
  locationId: text(order.square_location_id),
  applicationId: text(order.square_application_id),
  menuIds: (order.menus ?? []).map((menu) => text(menu.square_menu_id)).filter(Boolean),
  menuLabels: new Map(
    (order.menus ?? []).flatMap((menu): [string, string][] =>
      text(menu.square_menu_id) && text(menu.name) ? [[text(menu.square_menu_id), text(menu.name)]] : [],
    ),
  ),
  itemCopy: (order.items ?? []).flatMap((row): ItemCopy[] =>
    text(row.square_item)
      ? [{ item: text(row.square_item), name: text(row.name), subtitle: text(row.subtitle), card: text(row.card) }]
      : [],
  ),
  extras: (order.items ?? []).flatMap((row) =>
    text(row.square_item) && text(row.menu) ? [{ item: text(row.square_item), menu: text(row.menu) }] : [],
  ),
  ticketMinutes: positive(order.kitchen_ticket_minutes, 10),
  settings: (order.options ?? []).flatMap((row) => {
    const listId = text(row.square_option_list_id);
    if (!listId) return [];
    const limit = (value: number | null) => (value != null && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null);
    return [
      {
        itemId: text(row.square_item_id),
        listId,
        label: text(row.label),
        min: limit(row.min),
        max: limit(row.max),
        hidden: row.hidden === true,
      },
    ];
  }),
});

type Loaded = { menus: Menu[]; stockUnknown: boolean };

const placeExtras = (config: Config, objects: CatalogObject[]): Extra[] => {
  const squareName = (id: string) => objects.find((object) => object.id === id)?.category_data?.name ?? "";
  return config.extras.flatMap(({ item, menu }) => {
    const wanted = menu.toLowerCase();
    const menuId = config.menuIds.find(
      (id) => id === menu || [config.menuLabels.get(id) ?? "", squareName(id)].some((name) => name.trim().toLowerCase() === wanted),
    );
    return menuId ? [{ itemId: item, menuId }] : [];
  });
};

let cachedMenu: { at: number; key: string; loaded: Loaded } | null = null;
let cachedApplicationId: string | null = null;

const loadMenus = async (token: string, config: Config, fresh: boolean): Promise<Loaded> => {
  const key = JSON.stringify([config.locationId, config.menuIds, config.settings, config.extras]);
  if (!fresh && cachedMenu && cachedMenu.key === key && Date.now() - cachedMenu.at < MENU_CACHE_MS) {
    return cachedMenu.loaded;
  }
  const objects = await fetchCatalog(
    token,
    config.locationId,
    config.menuIds,
    config.extras.map((extra) => extra.item),
  );
  const base = {
    locationId: config.locationId,
    menuIds: config.menuIds,
    objects,
    settings: config.settings,
    extras: placeExtras(config, objects),
  };
  const tracked = [
    ...new Set(
      buildMenus({ ...base, counts: null }).flatMap((menu) =>
        menu.groups.flatMap((group) =>
          group.items.flatMap((item) => item.variations.filter((v) => v.tracked).map((v) => v.id)),
        ),
      ),
    ),
  ];
  let counts: Map<string, number> | null = new Map();
  if (tracked.length) {
    counts = await stockCounts(token, config.locationId, tracked).catch((error) => {
      console.error("Could not read stock counts from Square:", error);
      return null;
    });
  }
  const loaded = { menus: buildMenus({ ...base, counts }), stockUnknown: counts == null };
  cachedMenu = { at: Date.now(), key, loaded };
  return loaded;
};

const labelled = (menus: Menu[], config: Config): Menu[] =>
  menus.map((menu) => ({ ...menu, label: config.menuLabels.get(menu.id) ?? "" }));

const copyFor = (item: Item, config: Config): ItemCopy | undefined =>
  config.itemCopy.find((row) => row.item === item.id || row.item.toLowerCase() === item.name.toLowerCase());

const menuReply = (menus: Menu[], config: Config): CarrierJsonValue =>
  labelled(menus, config).map((menu) => ({
    id: menu.id,
    name: menu.label || menu.name,
    hours: hoursLabel(menu.periods),
    groups: menu.groups.map((group) => ({
      id: group.id,
      name: group.name,
      items: group.items.map((item) => ({
        id: item.id,
        menu: item.menuId,
        name: item.name,
        label: copyFor(item, config)?.name || item.name,
        subtitle: copyFor(item, config)?.subtitle ?? "",
        card: copyFor(item, config)?.card ?? "",
        description: item.description,
        image: item.imageUrl,
        sold_out: item.soldOut,
        variations: item.variations.map((variation) => ({
          id: variation.id,
          name: variation.name,
          price_cents: variation.priceCents,
          sold_out: variation.soldOut,
          stock: variation.stock,
        })),
        option_groups: item.optionGroups.map((group) => ({
          id: group.id,
          name: group.name,
          min: group.min,
          max: group.max,
          quantities: group.quantities,
          options: group.options.map((option) => ({
            id: option.id,
            name: option.name,
            price_cents: option.priceCents,
            sold_out: option.soldOut,
            default_quantity: option.defaultQuantity,
          })),
        })),
      })),
    })),
  }));

const linesReply = (lines: PricedLine[]): CarrierJsonValue =>
  lines.map((line) => ({
    name: lineName(line.item, line.variation),
    options: optionsSummary(line),
    quantity: line.quantity,
    total_cents: line.totalCents,
  }));

const orderDraft = (config: Config, lines: PricedLine[]): OrderDraft => ({
  location_id: config.locationId,
  source: { name: ORDER_SOURCE },
  line_items: orderLineItems(lines),
  pricing_options: { auto_apply_taxes: true },
});

const ORDER_NUMBER_ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679";

/** Six characters derived from the checkout's key, so a retried checkout keeps its number. */
const orderNumber = async (key: string): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return Array.from(digest.slice(0, 6), (byte) => ORDER_NUMBER_ALPHABET[byte % ORDER_NUMBER_ALPHABET.length]).join("");
};

const carrier: Carrier = async (_params, body, objects): Promise<Reply> => {
  const config = readConfig(objects.online_order);
  const token = objects.dinner.square_access_token;
  if (!token || !config.locationId || !config.menuIds.length) {
    throw new Error(
      "Online ordering is not configured — set square_location_id and menus on the online_order object, and square_access_token on the dinner object.",
    );
  }
  const fields =
    body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;

  // ---- GET: the menu ----------------------------------------------------------
  if (!fields) {
    let loaded: Loaded;
    try {
      loaded = await loadMenus(token, config, false);
    } catch (error) {
      console.error("Could not read the menu from Square:", error);
      return refuse("We couldn't load the menu just now — please try again in a moment.");
    }
    const days = config.paused ? [] : pickupDays(labelled(loaded.menus, config), config.rules);
    let applicationId = config.applicationId || cachedApplicationId;
    if (!applicationId) {
      applicationId = await applicationIdFor(token).catch((error) => {
        console.error("Could not look up the Square application id:", error);
        return null;
      });
      cachedApplicationId = applicationId;
    }
    const open = !config.paused && days.length > 0;
    return {
      ok: true,
      open,
      message: open ? "" : config.closedMessage,
      menus: menuReply(loaded.menus, config),
      pickup: days.map((day) => ({
        date: day.date,
        label: day.label,
        slots: day.slots.map((slot) => ({ time: slot.time, label: slot.label, menus: slot.menus })),
      })),
      closures: upcomingClosures(config.rules.closures, config.rules.aheadDays),
      tips: config.tips,
      payments: applicationId ? { application_id: applicationId, location_id: config.locationId } : null,
    };
  }

  const action = text(fields.action);
  if (action !== "quote" && action !== "pay") return refuse("We didn't understand that request.");
  if (config.paused) return refuse(config.closedMessage, { closed: true });

  let loaded: Loaded;
  try {
    loaded = await loadMenus(token, config, true);
  } catch (error) {
    console.error("Could not read the menu from Square:", error);
    return refuse("We couldn't reach Square just now — please try again in a moment.");
  }
  const cart = checkCart(loaded.menus, fields.items);
  if ("error" in cart) return refuse(cart.error, { menu_changed: true });
  const { lines } = cart;
  if (loaded.stockUnknown && tracksStock(lines)) {
    return refuse("We couldn't check how many are left just now — please try again in a moment.");
  }

  // ---- quote ------------------------------------------------------------------
  if (action === "quote") {
    try {
      const priced = await calculateOrder(token, orderDraft(config, lines));
      const total = priced.total_money?.amount ?? 0;
      const tax = priced.total_tax_money?.amount ?? 0;
      return { ok: true, lines: linesReply(lines), subtotal_cents: total - tax, tax_cents: tax, total_cents: total };
    } catch (error) {
      console.error("Could not price an order with Square:", error);
      return refuse("We couldn't price your order just now — please try again in a moment.");
    }
  }

  // ---- pay --------------------------------------------------------------------
  const date = text(fields.date);
  const time = text(fields.time);
  const minutes = parseClock(time);
  const days = pickupDays(labelled(loaded.menus, config), config.rules);
  if (!isDate(date) || minutes == null || !slotOpen(days, date, time, cartMenus(lines))) {
    return refuse("That pickup time isn't available any more — please pick another.", { pickup_changed: true });
  }
  const name = text(fields.name).slice(0, 80);
  if (!name) return refuse("Please tell us your name.");
  const email = text(fields.email);
  if (!EMAIL_RE.test(email)) return refuse("That email address doesn't look right.");
  const sourceId = text(fields.source_id);
  if (!sourceId) return refuse("Please enter your payment details.");
  const key = text(fields.key);
  if (!KEY_RE.test(key)) return refuse("Something went wrong — refresh the page and try again.");
  const tipCents = whole(fields.tip_cents);
  const expectedTotal = whole(fields.expected_total_cents);
  if (tipCents == null || expectedTotal == null) return refuse("Something went wrong — refresh the page and try again.");
  if (tipCents > Math.max(expectedTotal, 100_00)) return refuse("That tip looks too big — please check it.");

  const number = await orderNumber(key);
  const pickupAt = localInstant(date, minutes);
  const pickupLabel = `${dateLabel(date)} at ${clockLabel(minutes)}`;
  const draft: OrderDraft = {
    ...orderDraft(config, lines),
    reference_id: number,
    fulfillments: [
      {
        type: "PICKUP",
        state: "PROPOSED",
        pickup_details: {
          schedule_type: "SCHEDULED",
          pickup_at: pickupAt.toISOString(),
          ...(config.ticketMinutes > 0 ? { prep_time_duration: `PT${config.ticketMinutes}M` } : {}),
          recipient: { display_name: name, email_address: email },
          note: `Online order ${number}`,
        },
      },
    ],
  };

  let order;
  try {
    order = await createOrder(token, draft, `${key}-order`);
  } catch (error) {
    console.error("Could not create a Square order:", error);
    return refuse("We couldn't place your order just now — you haven't been charged. Please try again.");
  }
  const total = order.total_money?.amount ?? 0;
  const tax = order.total_tax_money?.amount ?? 0;
  const cancel = () =>
    cancelOrder(token, config.locationId, order, `${key}-cancel`).catch((error) =>
      console.error(`Could not cancel unpaid order ${order.id}:`, error),
    );

  if (total !== expectedTotal) {
    await cancel();
    return refuse("Your order's total changed — please check it and pay again.", { menu_changed: true });
  }

  let receiptUrl = "";
  try {
    const payment = await createPayment(token, {
      source_id: sourceId,
      idempotency_key: `${key}-pay`,
      amount_money: { amount: total, currency: order.total_money?.currency ?? "USD" },
      ...(tipCents ? { tip_money: { amount: tipCents, currency: order.total_money?.currency ?? "USD" } } : {}),
      order_id: order.id!,
      location_id: config.locationId,
      reference_id: number,
      buyer_email_address: email,
      note: `Online order ${number} — ${name}`.slice(0, 500),
      ...(text(fields.verification_token) ? { verification_token: text(fields.verification_token) } : {}),
      autocomplete: true,
    });
    receiptUrl = payment.receipt_url ?? "";
  } catch (error) {
    const decline = declineMessage(error);
    if (decline) {
      await cancel();
      return refuse(decline, { declined: true });
    }
    console.error(`Could not take payment for order ${order.id}:`, error);
    if (!(error instanceof SquareError) || error.status >= 500) {
      return refuse(
        "We couldn't confirm your payment. Please don't pay again yet — text us at (760) 239-7919 and we'll check on it.",
        { unconfirmed: true },
      );
    }
    await cancel();
    return refuse("We couldn't take payment just now — you haven't been charged. Please try again.");
  }

  const confirmation = {
    number,
    name,
    email,
    pickup: pickupLabel,
    lines,
    subtotalCents: total - tax,
    taxCents: tax,
    tipCents,
    totalCents: total + tipCents,
    instructions: config.instructions,
    address: ADDRESS,
    siteUrl: objects.SITE_URL || "https://nice-dream.com",
  };
  await sendConfirmation(
    objects.EMAIL,
    config.emailFrom,
    REPLY_TO,
    confirmation,
    confirmationEmail(config.emailSubject, confirmation),
  );

  return {
    ok: true,
    confirmation: {
      number,
      name,
      email,
      pickup: pickupLabel,
      lines: linesReply(lines),
      subtotal_cents: confirmation.subtotalCents,
      tax_cents: tax,
      tip_cents: tipCents,
      total_cents: confirmation.totalCents,
      receipt_url: receiptUrl,
    },
  };
};

export default carrier;

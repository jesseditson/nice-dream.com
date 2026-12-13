import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { OnlineOrderObject } from "./archival-objects.d.ts";
import { fakeSquare } from "./fake-square.ts";
import { BOWL, CAKE, CAKES, LUNCH, SIDE_PICKLES, SIDE_POTATO, SIDES, catalog } from "./fixture.ts";
import carrier from "./index.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const onlineOrder = (extra: Partial<OnlineOrderObject> = {}): OnlineOrderObject => ({
  path: "online_order",
  order: null,
  title: "Order for Pickup",
  blurb: "",
  paused: false,
  closed_message: "Closed for the holidays, back Thursday!",
  pickup_instructions: "Grab your order from the kitchen.",
  store_policies: "",
  slot_minutes: 15,
  prep_minutes: 15,
  order_ahead_days: 7,
  kitchen_ticket_minutes: 10,
  tip_percents: "18, 20, 25",
  email_subject: "Your Nice Dream order {number} — pickup {pickup}",
  email_from: "",
  square_location_id: "LD5VJT9B9ADK7",
  square_application_id: "",
  menus: [{ square_menu_id: LUNCH, name: "" }, { square_menu_id: CAKES, name: "Pastries" }],
  items: [
    { square_item: BOWL, name: "", subtitle: "Comes with 3 market sides", menu: "", card: "" },
    { square_item: SIDE_PICKLES, name: "Pickles", subtitle: "", menu: "lunch", card: "Add Lunch Sides" },
  ],
  options: [{ square_item_id: BOWL, square_option_list_id: SIDES, label: "Sides", min: null, max: 3, hidden: false }],
  closures: [],
  ...extra,
});

const run = (body: unknown, extra: Partial<OnlineOrderObject> = {}) => {
  const sent: { to: unknown; subject: string; text?: string }[] = [];
  const objects = {
    online_order: onlineOrder(extra),
    dinner: { square_access_token: "token" },
    SITE_URL: "https://nice-dream.com",
    EMAIL: {
      send: async (message: { to: unknown; subject: string; text?: string }) => {
        sent.push(message);
        return { id: "1", from: "hello@nice-dream.com" };
      },
    },
  } as unknown as Parameters<typeof carrier>[2];
  return Promise.resolve(carrier(new URLSearchParams(), body as never, objects)).then((reply) => ({
    reply: reply as Record<string, any>,
    sent,
  }));
};

const items = [
  { item: BOWL, menu: LUNCH, variation: "STEELHEAD", quantity: 1, options: { [SIDES]: { POTATO: 2, VEG: 1 } } },
  { item: CAKE, menu: CAKES, variation: "APPLE", quantity: 1, options: {} },
];

const sharedSlot = (reply: Record<string, any>) => {
  for (const day of reply.pickup) {
    const slot = day.slots.find((entry: { menus: string[] }) => entry.menus.includes(LUNCH) && entry.menus.includes(CAKES));
    if (slot) return { date: day.date, time: slot.time };
  }
  throw new Error("no shared slot");
};

const pay = (slot: { date: string; time: string }, extra: Record<string, unknown> = {}) => ({
  action: "pay",
  items,
  ...slot,
  name: "Ren Example",
  email: "ren@example.com",
  tip_cents: 820,
  expected_total_cents: 4459,
  source_id: "cnon:card-nonce-ok",
  key: "abcdefghijklmnop1234",
  ...extra,
});

test("GET answers with the menu, pickup times, tips and what the card form needs", async () => {
  const square = fakeSquare(catalog());
  globalThis.fetch = square.fetcher as typeof fetch;
  const { reply } = await run(null);
  assert.equal(reply.ok, true);
  assert.equal(reply.open, true);
  assert.deepEqual(reply.menus.map((menu: { name: string }) => menu.name), ["Lunch", "Pastries"]);
  const lunchItems = reply.menus[0].groups.flatMap((group: { items: unknown[] }) => group.items);
  const bowl = lunchItems.find((item: { id: string }) => item.id === BOWL);
  assert.deepEqual([bowl.name, bowl.label, bowl.subtitle], ["Lunch Bowl", "Lunch Bowl", "Comes with 3 market sides"]);
  const pickles = lunchItems.find((item: { id: string }) => item.id === SIDE_PICKLES);
  assert.deepEqual([pickles.name, pickles.label, pickles.menu, pickles.card], ["Side Pickles (4 oz)", "Pickles", LUNCH, "Add Lunch Sides"]);
  assert.equal(bowl.card, "");
  assert.equal(lunchItems.some((item: { id: string }) => item.id === SIDE_POTATO), false);
  assert.deepEqual(reply.tips, [18, 20, 25]);
  assert.deepEqual(reply.payments, { application_id: "sq0idp-fake-application", location_id: "LD5VJT9B9ADK7" });
  assert.ok(reply.pickup.length >= 3);
});

test("a quote prices the cart with Square's tax", async () => {
  globalThis.fetch = fakeSquare(catalog()).fetcher as typeof fetch;
  const { reply } = await run({ action: "quote", items });
  assert.deepEqual(
    { subtotal: reply.subtotal_cents, tax: reply.tax_cents, total: reply.total_cents },
    { subtotal: 4100, tax: 359, total: 4459 },
  );
});

test("paying creates a pickup order, charges it with the tip on the payment, and emails a confirmation", async () => {
  const square = fakeSquare(catalog());
  globalThis.fetch = square.fetcher as typeof fetch;
  const slot = sharedSlot((await run(null)).reply);
  const { reply, sent } = await run(pay(slot));
  assert.equal(reply.ok, true, reply.error);
  assert.match(reply.confirmation.number, /^[A-Z0-9]{6}$/);
  assert.equal(reply.confirmation.total_cents, 4459 + 820);

  const created = square.calls.find((call) => call.path === "/v2/orders")!.body as Record<string, any>;
  const fulfillment = created.order.fulfillments[0];
  assert.equal(fulfillment.type, "PICKUP");
  assert.equal(fulfillment.pickup_details.schedule_type, "SCHEDULED");
  assert.equal(fulfillment.pickup_details.prep_time_duration, "PT10M", "tickets print 10 minutes before pickup");
  assert.equal(fulfillment.pickup_details.recipient.display_name, "Ren Example");
  assert.equal(fulfillment.pickup_details.recipient.email_address, "ren@example.com");
  assert.equal(created.order.reference_id, reply.confirmation.number);
  assert.equal(created.order.line_items.length, 2, "the tip isn't a line item");

  const payment = square.payments[0] as Record<string, any>;
  assert.deepEqual(payment.amount_money, { amount: 4459, currency: "USD" });
  assert.deepEqual(payment.tip_money, { amount: 820, currency: "USD" });
  assert.equal(payment.buyer_email_address, "ren@example.com");

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "ren@example.com");
  assert.match(sent[0].subject, new RegExp(`order ${reply.confirmation.number}`));
  assert.match(sent[0].text ?? "", /Grab your order from the kitchen\./);
});

test("a declined card cancels the order and says why", async () => {
  const square = fakeSquare(catalog(), { decline: "CVV_FAILURE" });
  globalThis.fetch = square.fetcher as typeof fetch;
  const slot = sharedSlot((await run(null)).reply);
  const { reply, sent } = await run(pay(slot, { key: "declined-key-0000001" }));
  assert.equal(reply.ok, false);
  assert.match(reply.error, /security code/);
  assert.equal([...square.orders.values()][0].state, "CANCELED");
  assert.equal(sent.length, 0);
});

test("refuses when the total changed, the time isn't open for the cart, or ordering is paused", async () => {
  const square = fakeSquare(catalog());
  globalThis.fetch = square.fetcher as typeof fetch;
  const slot = sharedSlot((await run(null)).reply);
  const changed = await run(pay(slot, { expected_total_cents: 4000, key: "changed-key-00000001" }));
  assert.equal(changed.reply.ok, false);
  assert.equal([...square.orders.values()][0].state, "CANCELED");
  assert.equal(square.payments.length, 0);

  const early = await run(pay({ date: slot.date, time: "08:00" }, { key: "early-key-000000001" }));
  assert.match(early.reply.error, /pickup time isn't available/);

  const paused = await run(pay(slot), { paused: true });
  assert.deepEqual([paused.reply.ok, paused.reply.error], [false, "Closed for the holidays, back Thursday!"]);
  const menu = await run(null, { paused: true });
  assert.deepEqual([menu.reply.open, menu.reply.message, menu.reply.pickup], [false, "Closed for the holidays, back Thursday!", []]);
});

test("a whole-day closure takes the day off the pickup times", async () => {
  globalThis.fetch = fakeSquare(catalog()).fetcher as typeof fetch;
  const first = (await run(null)).reply.pickup[0].date;
  const { reply } = await run(null, { closures: [{ date: first, from: null, until: null, menu: null, label: "Christmas" }] });
  assert.notEqual(reply.pickup[0].date, first);
  assert.deepEqual(reply.closures[0], { date: first, label: reply.closures[0].label, whole_day: true, note: "Christmas" });
});

test("a closure can name a menu by the name the page shows", async () => {
  globalThis.fetch = fakeSquare(catalog()).fetcher as typeof fetch;
  type Day = { date: string; slots: { menus: string[] }[] };
  const serves = (day: Day | undefined, menu: string) => Boolean(day?.slots.some((slot) => slot.menus.includes(menu)));
  const before = (await run(null)).reply.pickup as Day[];
  const date = before.find((day) => serves(day, CAKES) && serves(day, LUNCH))!.date;
  const { reply } = await run(null, { closures: [{ date, from: null, until: null, menu: "pastries", label: "" }] });
  const day = (reply.pickup as Day[]).find((entry) => entry.date === date);
  assert.equal(serves(day, CAKES), false);
  assert.equal(serves(day, LUNCH), true);
});

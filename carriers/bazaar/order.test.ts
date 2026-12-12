import assert from "node:assert/strict";
import { test } from "node:test";
import type { HolidayBazaarObject } from "./archival-objects.d.ts";
import {
  checkoutItems,
  describeLines,
  isOnSale,
  localInstant,
  localStamp,
  parseLines,
  quantitiesHeld,
  quantitiesOf,
  readMenu,
  spotsLeft,
  spotsRefusal,
} from "./order.ts";

const bazaar: HolidayBazaarObject = {
  path: "holiday_bazaar",
  order: null,
  title: "Holiday Bazaar",
  starts: "2026-12-24 08:00:00",
  ends: "2026-12-24 21:00:00",
  orders_close: null,
  max_per_item: 4,
  blurb: null,
  reserve_note: null,
  flyer: null,
  service: [],
  cookie: [],
  all_day: [
    { name: "Cookie Box", price: 45, price_note: "for 12", description: null, variant_id: "", spots: null, taxed: null },
    { name: "Holiday Goods", price: null, price_note: null, description: null, variant_id: null, spots: null, taxed: null },
    { name: "Gingerbread House Kit", price: 55, price_note: null, description: null, variant_id: "var_kit", spots: 20, taxed: null },
  ],
  happening: [
    { time: "9am", title: "Coffee Cupping", host: null, price: null, description: null, light: "morning", variant_id: null, spots: 8, taxed: null },
    { time: "3pm", title: "Tamalada", host: "Evelyn", price: 15, description: null, light: "golden", variant_id: null, spots: 12, taxed: null },
  ],
};

const menu = readMenu(bazaar);
const line = (key: string, quantity: number) => {
  const item = menu.items.find((entry) => entry.key === key)!;
  return { key, name: item.name, quantity };
};

test("readMenu sells only what has a name and a price, keyed by list and position", () => {
  assert.deepEqual(
    menu.items.map((item) => [item.key, item.name, item.spots]),
    [
      ["all_day.0", "Cookie Box", null],
      ["all_day.2", "Gingerbread House Kit", 20],
      ["happening.1", "Tamalada", 12],
    ],
  );
  assert.equal(menu.maxPerItem, 4);
  assert.equal(readMenu({ ...bazaar, max_per_item: null }).maxPerItem, 10);
});

test("localStamp reads archival's date shapes", () => {
  assert.equal(localStamp("2026-12-24 08:00:00"), "2026-12-24 08:00");
  assert.equal(localStamp("2026-12-24T08:00:00.0"), "2026-12-24 08:00");
  assert.equal(localStamp(""), null);
});

test("localInstant is Yucca Valley wall time", () => {
  assert.equal(localInstant("2026-12-24 08:00").toISOString(), "2026-12-24T16:00:00.000Z");
});

test("orders close when the bazaar opens, or at orders_close", () => {
  assert.equal(isOnSale(bazaar, new Date("2026-12-24T15:59:00Z")), true);
  assert.equal(isOnSale(bazaar, new Date("2026-12-24T16:00:00Z")), false);
  const later = { ...bazaar, orders_close: "2026-12-24 15:00:00" };
  assert.equal(isOnSale(later, new Date("2026-12-24T22:59:00Z")), true);
  assert.equal(isOnSale(later, new Date("2026-12-24T23:00:00Z")), false);
  assert.equal(isOnSale({ ...bazaar, starts: null }, new Date("2026-01-01T00:00:00Z")), false);
});

test("parseLines takes what's on the page and refuses what isn't", () => {
  const lines = parseLines({ items: [line("all_day.0", 2), line("happening.1", 0), line("happening.1", 1)] }, menu);
  assert.ok(Array.isArray(lines));
  assert.deepEqual(
    lines.map(({ item, quantity }) => [item.name, quantity]),
    [
      ["Cookie Box", 2],
      ["Tamalada", 1],
    ],
  );
  assert.deepEqual(parseLines({ items: [] }, menu), { error: "Your order is empty." });
  assert.deepEqual(parseLines({ items: [line("all_day.0", 5)] }, menu), { error: "Up to 4 of each per order." });
  assert.deepEqual(parseLines({ items: [{ key: "all_day.1", name: "Holiday Goods", quantity: 1 }] }, menu), {
    error: "Something on this page has changed — refresh it and try again.",
  });
  assert.deepEqual(parseLines({ items: [{ key: "all_day.0", name: "Tamalada", quantity: 1 }] }, menu), {
    error: "Something on this page has changed — refresh it and try again.",
  });
  assert.ok("error" in parseLines({ items: [line("all_day.0", 1), line("all_day.0", 1)] }, menu));
});

test("spots count paid checkouts and ones still within their hold, by name", () => {
  const now = Date.parse("2026-12-20T20:00:00Z");
  const held = quantitiesHeld(
    [
      { status: "paid", createdAt: now - 86_400_000, quantities: { Tamalada: 3, "Cookie Box": 1 } },
      { status: "open", createdAt: now - 60_000, quantities: { Tamalada: 2 } },
      { status: "open", createdAt: now - 3_600_000, quantities: { Tamalada: 5 } },
      { status: "expired", createdAt: now - 60_000, quantities: { Tamalada: 5 } },
    ],
    now,
  );
  assert.deepEqual(held, { Tamalada: 5, "Cookie Box": 1 });
  const left = spotsLeft(menu, held);
  assert.deepEqual(left, { "all_day.2": 20, "happening.1": 7 });

  const ok = parseLines({ items: [line("happening.1", 4)] }, menu);
  const over = parseLines({ items: [line("all_day.0", 4), line("happening.1", 4)] }, menu);
  assert.ok(Array.isArray(ok) && Array.isArray(over));
  assert.equal(spotsRefusal(ok, { "happening.1": 7 }), null);
  assert.equal(spotsRefusal(over, { "happening.1": 3 }), "Only 3 left of Tamalada.");
  assert.equal(spotsRefusal(over, { "happening.1": 0 }), "Tamalada is sold out.");
});

test("checkout lines use variants where set, and carry the note on the first", () => {
  const lines = parseLines({ items: [line("all_day.2", 1), line("happening.1", 2)] }, menu);
  assert.ok(Array.isArray(lines));
  assert.deepEqual(checkoutItems(lines, "Holiday Bazaar · Ada · +17605550100"), [
    { variant: "var_kit", quantity: 1, note: "Holiday Bazaar · Ada · +17605550100" },
    { name: "Tamalada", amount: 1500, quantity: 2 },
  ]);
  assert.equal(describeLines(lines), "1 × Gingerbread House Kit, 2 × Tamalada");
  assert.deepEqual(quantitiesOf(lines), { "Gingerbread House Kit": 1, Tamalada: 2 });
});

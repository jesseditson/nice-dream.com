import assert from "node:assert/strict";
import { test } from "node:test";
import type { EventObject } from "./archival-objects.d.ts";
import {
  checkoutItems,
  describeSelection,
  findEvent,
  guestCount,
  guestsHeld,
  isOnSale,
  localInstant,
  localStamp,
  parseSelection,
  readMenu,
  spotsLeft,
  spotsRefusal,
} from "./order.ts";

const event = (path: string, starts: string): EventObject => ({
  path,
  order: null,
  title: "Film Studies",
  starts,
  postponed_from: null,
  ends: null,
  summary: null,
  image: null,
  image_alt: null,
  rsvp_url: null,
  rsvp_label: null,
  draft: null,
  theme: null,
  max_per_ticket: 4,
  max_guests: 50,
  tips: null,
  two_tops: null,
  four_tops: null,
  communal_tables: null,
  seating: [],
  performer: [],
  ticket: [
    { name: "Admission", description: null, price: 15, variant_id: "", add_on: null },
    { name: "Unpriced", description: null, price: null, variant_id: "", add_on: null },
  ],
});

const studies = event("event/film-studies", "2026-12-01 18:00:00");

test("readMenu keeps every ticket's position, and only sells priced ones", () => {
  const menu = readMenu(studies);
  assert.deepEqual(
    menu.tickets.map((ticket) => ticket.available),
    [true, false],
  );
  assert.equal(menu.maxPerTicket, 4);
  assert.equal(menu.maxGuests, 50);
  assert.equal(readMenu({ ...studies, max_guests: null }).maxGuests, null);
  assert.equal(readMenu({ ...studies, max_guests: 0 }).maxGuests, null);
});

test("localStamp reads archival's date shapes", () => {
  assert.equal(localStamp("2026-12-01 18:00:00"), "2026-12-01 18:00");
  assert.equal(localStamp("2026-12-01T18:00:00.0"), "2026-12-01 18:00");
  assert.equal(localStamp("2026-12-01"), "2026-12-01 00:00");
  assert.equal(localStamp(""), null);
});

test("localInstant is Yucca Valley wall time", () => {
  assert.equal(localInstant("2026-12-01 18:00").toISOString(), "2026-12-02T02:00:00.000Z");
  assert.equal(localInstant("2026-07-01 18:00").toISOString(), "2026-07-02T01:00:00.000Z");
});

test("tickets are on sale until the event starts", () => {
  const screening = studies;
  assert.equal(isOnSale(screening, new Date("2026-12-02T01:59:00Z")), true);
  assert.equal(isOnSale(screening, new Date("2026-12-02T02:00:00Z")), false);
});

test("findEvent", () => {
  const events = [studies, event("event/supper", "2026-11-03 18:00:00")];
  assert.equal(findEvent(events, "film-studies")?.path, "event/film-studies");
  assert.equal(findEvent(events, "event/supper")?.path, "event/supper");
  assert.equal(findEvent(events, "../dinner"), null);
});

test("parseSelection", () => {
  const menu = readMenu(studies);
  assert.deepEqual(parseSelection({ tickets: { 0: 2 } }, menu), { tickets: [2, 0], tip: 0 });
  assert.ok("error" in parseSelection({ tickets: {} }, menu));
  assert.ok("error" in parseSelection({}, menu));
  assert.ok("error" in parseSelection({ tickets: { 0: 5 } }, menu));
  assert.ok("error" in parseSelection({ tickets: { 0: 1.5 } }, menu));
  assert.ok("error" in parseSelection({ tickets: { 7: 1 } }, menu));
  assert.ok("error" in parseSelection({ tickets: { 1: 1 } }, menu));
});

test("checkoutItems sell variants where set, and price the rest here", () => {
  const menu = readMenu(studies);
  const selection = { tickets: [2, 0], tip: 0 };
  assert.deepEqual(checkoutItems(menu, selection), [{ name: "Admission", amount: 1500, quantity: 2 }]);
  const sold = readMenu({ ...studies, ticket: [{ ...studies.ticket[0], variant_id: "VAR" }] });
  assert.deepEqual(checkoutItems(sold, { tickets: [2], tip: 0 }, "Film Studies · Ada"), [
    { variant: "VAR", quantity: 2, note: "Film Studies · Ada" },
  ]);
  assert.equal(describeSelection(menu, selection), "2 Admissions");
});

test("an add-on is a line of its own, but not a guest", () => {
  const menu = readMenu({
    ...studies,
    ticket: [...studies.ticket, { name: "Sake Bottle", description: null, price: 20, variant_id: "", add_on: true }],
  });
  const selection = parseSelection({ tickets: { 0: 3, 2: 1 } }, menu);
  assert.deepEqual(selection, { tickets: [3, 0, 1], tip: 0 });
  if ("error" in selection) return;
  assert.equal(guestCount(menu, selection), 3);
  assert.deepEqual(checkoutItems(menu, selection), [
    { name: "Admission", amount: 1500, quantity: 3 },
    { name: "Sake Bottle", amount: 2000, quantity: 1 },
  ]);
  assert.equal(describeSelection(menu, selection), "3 Admissions, 1 Sake Bottle");
  assert.deepEqual(parseSelection({ tickets: { 2: 1 } }, menu), { error: "Add a ticket for each guest too." });
});

test("a tip is its own line, only on an event that asks for one, and at most the order", () => {
  const tipping = readMenu({ ...studies, tips: true });
  const selection = parseSelection({ tickets: { 0: 2 }, tip: "$6.004" }, tipping);
  assert.deepEqual(selection, { tickets: [2, 0], tip: 6 });
  if ("error" in selection) return;
  assert.deepEqual(checkoutItems(tipping, selection, "Ada"), [
    { name: "Admission", amount: 1500, quantity: 2, note: "Ada" },
    { name: "Tip", amount: 600, quantity: 1, taxExempt: true },
  ]);
  assert.equal(describeSelection(tipping, { tickets: [2, 0], tip: 5.4 }), "2 Admissions, $5.40 tip");
  assert.deepEqual(parseSelection({ tickets: { 0: 2 }, tip: "" }, tipping), { tickets: [2, 0], tip: 0 });
  assert.deepEqual(parseSelection({ tickets: { 0: 2 }, tip: 30 }, tipping), { tickets: [2, 0], tip: 30 });
  assert.ok("error" in parseSelection({ tickets: { 0: 2 }, tip: 30.01 }, tipping));
  assert.ok("error" in parseSelection({ tickets: { 0: 2 }, tip: -1 }, tipping));
  assert.ok("error" in parseSelection({ tickets: { 0: 2 }, tip: "lots" }, tipping));
  assert.deepEqual(parseSelection({ tickets: { 0: 2 }, tip: 6 }, readMenu(studies)), { tickets: [2, 0], tip: 0 });
});

test("guestsHeld counts paid checkouts and fresh open ones", () => {
  const menu = readMenu(studies);
  const now = Date.parse("2026-11-20T20:00:00Z");
  const checkout = (status: string, minutesAgo: number, guests: number) => ({
    status,
    guests,
    createdAt: now - minutesAgo * 60_000,
  });
  const taken = guestsHeld(
    [
      checkout("paid", 600, 3),
      checkout("paid", 900, 2),
      checkout("open", 5, 4),
      checkout("open", 45, 4),
      checkout("canceled", 5, 4),
      checkout("expired", 5, 4),
      checkout("paid", 10, 0),
    ],
    now,
  );
  assert.equal(taken, 3 + 2 + 4);
  assert.equal(spotsLeft(menu, taken), 41);
  assert.equal(spotsLeft(menu, 60), 0);
  assert.equal(spotsLeft(readMenu({ ...studies, max_guests: null }), 60), null);
  assert.match(spotsRefusal(0), /sold out/);
  assert.equal(spotsRefusal(1), "Only 1 ticket left.");
});

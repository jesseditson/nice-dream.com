import assert from "node:assert/strict";
import { test } from "node:test";
import type { DinnerObject, EventObject } from "./archival-objects.d.ts";
import { HOLD_MINUTES } from "./order.ts";
import {
  type SeatedCheckout,
  assignTable,
  availability,
  formatTime,
  normalTime,
  partyRefusal,
  readPartyRules,
  readRoom,
  tableKind,
  tablesTaken,
} from "./tables.ts";

const nye = {
  path: "event/nye-shabu",
  starts: "2026-12-31 17:30:00",
  two_tops: 5,
  four_tops: 2,
  communal_tables: 2,
  seating: [{ time: "19:00" }, { time: "17:30" }, { time: "nonsense" }, { time: "17:30" }],
  ticket: [],
} as unknown as EventObject;

const minutes = (count: number) => count * 60_000;

test("readRoom reads the seatings in time order on the day the event starts", () => {
  const room = readRoom(nye);
  assert.ok(room);
  assert.deepEqual(
    room.seatings.map((seating) => seating.time),
    ["17:30", "19:00"],
  );
  assert.equal(room.seatings[0].at.toISOString(), "2027-01-01T01:30:00.000Z");
  assert.equal(room.seatings[1].at.toISOString(), "2027-01-01T03:00:00.000Z");
  assert.deepEqual(room.tables, { two: 5, four: 2, communal: 2 });
  assert.equal(readRoom({ ...nye, seating: [] }), null);
});

test("party sizes follow the dinner, and 2-tops never combine", () => {
  assert.equal(tableKind(1), "two");
  assert.equal(tableKind(2), "two");
  assert.equal(tableKind(3), "four");
  assert.equal(tableKind(4), "four");
  assert.equal(tableKind(5), "communal");
  assert.equal(tableKind(8), "communal");

  const room = readRoom(nye)!;
  const fourTopsGone = new Set(["F1", "F2"]);
  assert.equal(assignTable(room, "four", fourTopsGone), null, "a party of 3–4 never takes two 2-tops");
  assert.equal(assignTable(room, "two", fourTopsGone), "T1");
  assert.equal(assignTable(room, "communal", new Set(["C1"])), "C2");
});

test("readPartyRules takes the dinner's max_party and large-party notice", () => {
  const dinner = { max_party: 8, large_party_min: 6, large_party_notice: " Big group. " } as DinnerObject;
  assert.deepEqual(readPartyRules(dinner), { maxParty: 8, largePartyMin: 6, largePartyNotice: "Big group." });
  assert.deepEqual(readPartyRules(null), { maxParty: 8, largePartyMin: null, largePartyNotice: "" });
  assert.equal(partyRefusal(8, readPartyRules(dinner)), null);
  assert.match(partyRefusal(9, readPartyRules(dinner)) ?? "", /up to 8/);
});

test("paid and freshly held checkouts hold their table at their seating only", () => {
  const now = Date.parse("2026-12-20T20:00:00Z");
  const checkouts: SeatedCheckout[] = [
    { status: "paid", createdAt: now - minutes(600), seating: "17:30", table: "T1" },
    { status: "open", createdAt: now - minutes(5), seating: "17:30", table: "T2" },
    { status: "open", createdAt: now - minutes(HOLD_MINUTES + 1), seating: "17:30", table: "T3" },
    { status: "expired", createdAt: now - minutes(5), seating: "17:30", table: "T4" },
    { status: "paid", createdAt: now, seating: "19:00", table: "C1" },
    { status: "paid", createdAt: now, seating: null, table: null },
  ];
  assert.deepEqual([...tablesTaken(checkouts, "17:30", now)].sort(), ["T1", "T2"]);
  assert.deepEqual([...tablesTaken(checkouts, "19:00", now)], ["C1"]);

  const room = readRoom(nye)!;
  assert.deepEqual(availability(room, checkouts, new Date(now)), [
    { time: "17:30", open: true, free: { two: 3, four: 2, communal: 2 } },
    { time: "19:00", open: true, free: { two: 5, four: 2, communal: 1 } },
  ]);
});

test("a seating closes at its time, and the later one stays open", () => {
  const room = readRoom(nye)!;
  const between = new Date("2027-01-01T02:00:00Z");
  assert.deepEqual(
    availability(room, [], between).map((seating) => [seating.time, seating.open, seating.free.two]),
    [
      ["17:30", false, 0],
      ["19:00", true, 5],
    ],
  );
});

test("times read and print the way the page shows them", () => {
  assert.equal(normalTime("5:30"), "05:30");
  assert.equal(normalTime("19:00"), "19:00");
  assert.equal(normalTime("25:00"), null);
  assert.equal(formatTime("17:30"), "5:30pm");
  assert.equal(formatTime("19:00"), "7pm");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { type MenuHours, type PickupRules, dateLabel, hoursLabel, localInstant, pickupDays, slotOpen, upcomingClosures } from "./pickup.ts";

const LUNCH: MenuHours = {
  id: "LUNCH",
  name: "Lunch",
  periods: [4, 5, 6, 0].map((day) => ({ day, start: 11 * 60 + 15, end: 14 * 60 + 30 })),
};
const CAKES: MenuHours = { id: "CAKES", name: "Cakes", periods: [4, 5, 6, 0].map((day) => ({ day, start: 8 * 60, end: 19 * 60 })) };

const rules = (extra: Partial<PickupRules> = {}): PickupRules => ({
  slotMinutes: 15,
  prepMinutes: 15,
  aheadDays: 7,
  closures: [],
  ...extra,
});

// Tuesday, December 8th 2026, 9am in Yucca Valley.
const tuesday = localInstant("2026-12-08", 9 * 60);

test("offers Thursday through Sunday, a week ahead, never Monday to Wednesday", () => {
  const days = pickupDays([LUNCH, CAKES], rules(), tuesday);
  assert.deepEqual(days.map((day) => day.label), [
    "Thursday, December 10",
    "Friday, December 11",
    "Saturday, December 12",
    "Sunday, December 13",
  ]);
  const longer = pickupDays([LUNCH, CAKES], rules({ aheadDays: 9 }), tuesday);
  assert.equal(longer.at(-1)?.date, "2026-12-17");
});

test("slots run every 15 minutes through the end of each window, tagged with the menus open then", () => {
  const [thursday] = pickupDays([LUNCH, CAKES], rules(), tuesday);
  const lunch = thursday.slots.filter((slot) => slot.menus.includes("LUNCH"));
  assert.equal(lunch[0].label, "11:15 AM");
  assert.equal(lunch.at(-1)?.label, "2:30 PM");
  assert.equal(lunch.length, 14);
  assert.equal(thursday.slots[0].label, "8:00 AM");
  assert.equal(thursday.slots.at(-1)?.label, "7:00 PM");
  assert.deepEqual(thursday.slots.find((slot) => slot.time === "08:00")?.menus, ["CAKES"]);
  assert.deepEqual(thursday.slots.find((slot) => slot.time === "12:00")?.menus, ["LUNCH", "CAKES"]);
});

test("a cart with lunch and cakes only gets the times both share", () => {
  const days = pickupDays([LUNCH, CAKES], rules(), tuesday);
  assert.equal(slotOpen(days, "2026-12-10", "12:00", ["LUNCH", "CAKES"]), true);
  assert.equal(slotOpen(days, "2026-12-10", "16:00", ["CAKES"]), true);
  assert.equal(slotOpen(days, "2026-12-10", "16:00", ["LUNCH", "CAKES"]), false);
  assert.equal(slotOpen(days, "2026-12-09", "12:00", ["CAKES"]), false);
});

test("never offers a time less than the prep time away", () => {
  const now = localInstant("2026-12-10", 12 * 60 + 7);
  const [today] = pickupDays([LUNCH], rules(), now);
  assert.equal(today.date, "2026-12-10");
  assert.equal(today.slots[0].time, "12:30");
  const late = localInstant("2026-12-10", 14 * 60 + 20);
  assert.equal(pickupDays([LUNCH], rules(), late)[0].date, "2026-12-11");
});

test("closures take out whole days, parts of days, or one menu", () => {
  const days = pickupDays(
    [LUNCH, CAKES],
    rules({
      closures: [
        { date: "2026-12-10", from: null, until: null, menu: "", label: "Staff party" },
        { date: "2026-12-11", from: 13 * 60, until: null, menu: "lunch", label: "Event" },
        { date: "2026-12-12", from: 8 * 60, until: 10 * 60, menu: "", label: "" },
      ],
    }),
    tuesday,
  );
  assert.equal(days[0].date, "2026-12-11");
  const friday = days[0];
  assert.equal(friday.slots.filter((slot) => slot.menus.includes("LUNCH")).at(-1)?.time, "12:45");
  assert.equal(friday.slots.at(-1)?.time, "19:00");
  assert.equal(days[1].slots[0].time, "10:00");

  assert.deepEqual(
    upcomingClosures(
      [
        { date: "2026-12-10", from: null, until: null, menu: "", label: "Staff party" },
        { date: "2026-12-11", from: 13 * 60, until: null, menu: "Lunch", label: "Event" },
        { date: "2026-12-01", from: null, until: null, menu: "", label: "Past" },
        { date: "2026-12-25", from: null, until: null, menu: "", label: "Christmas" },
      ],
      7,
      tuesday,
    ),
    [
      { date: "2026-12-10", label: "Thursday, December 10", whole_day: true, note: "Staff party" },
      { date: "2026-12-11", label: "Friday, December 11", whole_day: false, note: "Event" },
    ],
  );
});

test("dates and instants are the restaurant's", () => {
  assert.equal(dateLabel("2026-12-25"), "Friday, December 25");
  assert.equal(localInstant("2026-12-10", 12 * 60).toISOString(), "2026-12-10T20:00:00.000Z");
  assert.equal(localInstant("2026-07-10", 12 * 60).toISOString(), "2026-07-10T19:00:00.000Z");
});

test("a menu's hours read as one line", () => {
  assert.equal(hoursLabel(LUNCH.periods), "Thu–Sun, 11:15 AM – 2:30 PM");
  assert.equal(
    hoursLabel([...CAKES.periods.slice(0, 2), { day: 0, start: 8 * 60, end: 16 * 60 }]),
    "Thu, Fri, 8:00 AM – 7:00 PM; Sun, 8:00 AM – 4:00 PM",
  );
});

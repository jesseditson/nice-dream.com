/**
 * The room and the calendar: which nights we seat, which tables a party takes,
 * and how bookings spread across the floor. Pure functions over `Rules`, so the
 * same logic prices availability and places a booking.
 *
 * Tables are "1".."N" for the 2-tops, the numbers after the last 2-top
 * ("11", "12") for the communal tables, and "C1".."Cn" for the center 4-tops.
 * Parties of 3 and 4 take a center 4-top, or adjacent 2-tops (1/2, 3/4, …)
 * combined into one; parties of 1–2 take a center only when no 2-top is free;
 * anything larger sits communal.
 *
 * The bar is its own area: seats "B1".."Bn", one guest each. A party only sits
 * there when it asks to, and the dining room never spills onto it.
 */

export type Rules = {
  timezone: string;
  slotMinutes: number;
  /** How long a booking holds its tables, unless an override covers its party size. */
  holdMinutes: number;
  /** How long a bar booking holds its seats; overrides holdMinutes and holdOverrides for the bar. */
  barHoldMinutes: number;
  holdOverrides: HoldOverride[];
  weekendsAhead: number;
  twoTops: number;
  firstTable: number;
  /** Center 4-tops, "C1".."Cn". */
  fourTops: number;
  /** Communal tables, numbered after the last 2-top. */
  communalTables: number;
  barSeats: number;
  maxParty: number;
  largePartyMin: number;
  /** First and last seating as minutes past midnight, by weekday (0 = Sunday). */
  seatings: Map<number, { first: number; last: number }>;
  /** `YYYY-MM-DD` dates we're closed, whatever `seatings` says. */
  closedDates: Set<string>;
};

/** Parties of `min`..`max` guests hold their tables for `minutes`. */
export type HoldOverride = { min: number; max: number; minutes: number };

export type Area = "dining" | "bar";

export type Seating = "two" | "four" | "communal";

export type Booking = {
  date: string;
  /** Seating time as minutes past midnight. */
  start: number;
  party: number;
  tables: string[];
  /** The Square order a walk-in's check is on. */
  check?: string;
};

/** The party sizes each area can still seat. */
export type SlotAvailability = {
  time: number;
  dining: number[];
  bar: number[];
};

const PAIR_SEATS = 4;
const DAY_CODES = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// ---- time & date helpers ----------------------------------------------------

export const parseHHMM = (value: string): number | null => {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?:\s*([ap])\.?m?\.?)?$/i);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toLowerCase();
  if (meridiem === "p" && hours < 12) hours += 12;
  if (meridiem === "a" && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
};

export const formatHHMM = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** `1110` → `"6:30 PM"`. */
export const formatClock = (minutes: number): string => {
  const hours24 = Math.floor(minutes / 60);
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${hours12}:${String(minutes % 60).padStart(2, "0")} ${hours24 < 12 ? "AM" : "PM"}`;
};

const splitDate = (date: string): [number, number, number] => {
  const [year, month, day] = date.split("-").map(Number);
  return [year, month, day];
};

export const isIsoDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Weekday of a `YYYY-MM-DD` string, 0 = Sunday. */
export const weekdayOf = (date: string): number => {
  const [year, month, day] = splitDate(date);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
};

export const addDays = (date: string, offset: number): string => {
  const [year, month, day] = splitDate(date);
  return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
};

const ordinal = (day: number): string => {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  switch (day % 10) {
    case 1: return `${day}st`;
    case 2: return `${day}nd`;
    case 3: return `${day}rd`;
    default: return `${day}th`;
  }
};

/** `"2026-04-29"` → `"Wednesday, April 29th"`. */
export const formatDateLabel = (date: string): string => {
  const [, month, day] = splitDate(date);
  return `${WEEKDAYS[weekdayOf(date)]}, ${MONTHS[month - 1]} ${ordinal(day)}`;
};

/** Today's date in the restaurant's timezone, not the server's. */
export const todayIn = (timezone: string, at: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

/** Minutes past midnight right now, in the restaurant's timezone. */
export const nowMinutesIn = (timezone: string, at: Date = new Date()): number => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  let hours = 0;
  let minutes = 0;
  for (const part of parts) {
    if (part.type === "hour") hours = Number(part.value);
    if (part.type === "minute") minutes = Number(part.value);
  }
  return (hours % 24) * 60 + minutes;
};

/** A local timestamp for the sheet, e.g. `"2026-10-02 11:46"`. */
export const timestampIn = (timezone: string): string =>
  `${todayIn(timezone)} ${formatHHMM(nowMinutesIn(timezone))}`;

/** schema.org openingHours day shorthand (`"Th-Sa"`, `"Fr Sa"`, `"Sa-Mo"`) → weekday indexes. */
export const parseDays = (spec: string): number[] => {
  const days = new Set<number>();
  for (const token of spec.split(/[\s,]+/).filter(Boolean)) {
    const [from, to] = token.split("-");
    const start = DAY_CODES.indexOf(from);
    const end = to ? DAY_CODES.indexOf(to) : start;
    if (start < 0 || end < 0) continue;
    for (let day = start; ; day = (day + 1) % 7) {
      days.add(day);
      if (day === end) break;
    }
  }
  return [...days];
};

// ---- the calendar -----------------------------------------------------------

/** Every seating time offered on `date`, open or not. */
export const slotsOn = (date: string, rules: Rules): number[] => {
  const window = rules.seatings.get(weekdayOf(date));
  if (!window) return [];
  const slots: number[] = [];
  for (let time = window.first; time <= window.last; time += rules.slotMinutes) slots.push(time);
  return slots;
};

const mondayOf = (date: string): string => addDays(date, -((weekdayOf(date) + 6) % 7));

/**
 * The service dates the form offers: every seating night from `today` through
 * the end of the `weekendsAhead`-th week that still has a night left in it.
 * Tonight is offered until its first seating, `now` being minutes past
 * midnight; once service starts, guests walk in.
 */
export const serviceDates = (today: string, now: number, rules: Rules): string[] => {
  const dates: string[] = [];
  const weeks = new Set<string>();
  const limit = 7 * (rules.weekendsAhead + 2);
  for (let offset = 0; offset < limit; offset += 1) {
    const date = addDays(today, offset);
    const window = rules.seatings.get(weekdayOf(date));
    if (!window || rules.closedDates.has(date) || (offset === 0 && now >= window.first)) continue;
    const week = mondayOf(date);
    if (!weeks.has(week)) {
      if (weeks.size >= rules.weekendsAhead) break;
      weeks.add(week);
    }
    dates.push(date);
  }
  return dates;
};

/** Whether `today` is a seating night and `now` falls between its first and last seating. */
export const servingNow = (today: string, now: number, rules: Rules): boolean => {
  const window = rules.seatings.get(weekdayOf(today));
  return !!window && !rules.closedDates.has(today) && now >= window.first && now <= window.last;
};

// ---- the floor --------------------------------------------------------------

export const seatingFor = (party: number): Seating =>
  party <= 2 ? "two" : party <= PAIR_SEATS ? "four" : "communal";

/** The center 4-tops, in the order they're filled: "C1", "C2", … */
export const centerIds = (rules: Rules): string[] =>
  Array.from({ length: rules.fourTops }, (_, index) => `C${index + 1}`);

/** The communal tables, numbered after the last 2-top: "11", "12" with ten 2-tops. */
export const communalIds = (rules: Rules): string[] =>
  Array.from({ length: rules.communalTables }, (_, index) => String(rules.twoTops + index + 1));

/** The first override covering `party` wins. */
export const holdFor = (party: number, rules: Rules): number =>
  rules.holdOverrides.find(({ min, max }) => party >= min && party <= max)?.minutes ?? rules.holdMinutes;

/** How long a party in `area` holds its seats. The bar holds for barHoldMinutes. */
export const holdForArea = (area: Area, party: number, rules: Rules): number =>
  area === "bar" ? rules.barHoldMinutes : holdFor(party, rules);

/** Tables held by any booking that overlaps a seating starting at `start` and lasting `hold`. */
export const occupiedAt = (
  bookings: Booking[],
  date: string,
  start: number,
  hold: number,
  rules: Rules,
): Set<string> => {
  const taken = new Set<string>();
  for (const booking of bookings) {
    if (booking.date !== date) continue;
    const area: Area = booking.tables.every((table) => table.startsWith("B")) ? "bar" : "dining";
    const overlaps =
      booking.start < start + hold && start < booking.start + holdForArea(area, booking.party, rules);
    if (overlaps) for (const table of booking.tables) taken.add(table);
  }
  return taken;
};

/**
 * Tables free for a seating starting at `start` and lasting `hold` but booked
 * back-to-back with it: a booking ends less than one slot before it, or starts
 * less than one slot after its hold is up, so staff would have to turn the table.
 */
export const turningAt = (
  bookings: Booking[],
  date: string,
  start: number,
  hold: number,
  rules: Rules,
): Set<string> => {
  const end = start + hold;
  const turning = new Set<string>();
  for (const booking of bookings) {
    if (booking.date !== date) continue;
    const area: Area = booking.tables.every((table) => table.startsWith("B")) ? "bar" : "dining";
    const bookingEnd = booking.start + holdForArea(area, booking.party, rules);
    const endsJustBefore = bookingEnd <= start && start - bookingEnd < rules.slotMinutes;
    const startsJustAfter = booking.start >= end && booking.start - end < rules.slotMinutes;
    if (endsJustBefore || startsJustAfter) for (const table of booking.tables) turning.add(table);
  }
  return turning;
};

// Centers and communal tables aren't positions in the row of 2-tops, so only 2-tops count as neighbours.
const distanceFrom = (table: number, taken: Set<string>, rules: Rules): number => {
  let nearest = Infinity;
  for (const id of taken) {
    const other = Number(id);
    if (other >= 1 && other <= rules.twoTops) nearest = Math.min(nearest, Math.abs(other - table));
  }
  return nearest;
};

/**
 * The tables a party of this seating should get, or null when none are free.
 * A party of 3–4 takes a center 4-top while one is free and a pair of 2-tops
 * after that. A party of 1–2 takes a 2-top, and a center only once no 2-top
 * can seat it. 2-tops and pairs go to whichever free spot is furthest from
 * anyone already seated, ties broken toward `firstTable`, so an empty room
 * fills from the middle outward and neighbours stay as far apart as the night
 * allows. Tables in `turning` are only used when nothing else of that kind
 * fits — a turning 2-top still beats a center for a party of two.
 */
export const assignTables = (
  seating: Seating,
  taken: Set<string>,
  rules: Rules,
  turning: Set<string> = new Set(),
): string[] | null => {
  const pick = (kind: Seating | "center"): string[] | null =>
    (turning.size ? pickTables(kind, new Set([...taken, ...turning]), taken, rules) : null) ??
    pickTables(kind, taken, taken, rules);
  return seating === "two" ? pick("two") ?? pick("center") : pick(seating);
};

/** `blocked` tables can't be chosen; `taken` ones are the neighbours spacing keeps away from. */
const pickTables = (
  seating: Seating | "center",
  blocked: Set<string>,
  taken: Set<string>,
  rules: Rules,
): string[] | null => {
  const firstFree = (ids: string[]): string[] | null => {
    const id = ids.find((candidate) => !blocked.has(candidate));
    return id ? [id] : null;
  };
  if (seating === "communal") return firstFree(communalIds(rules));
  if (seating === "center") return firstFree(centerIds(rules));
  if (seating === "four") {
    const center = firstFree(centerIds(rules));
    if (center) return center;
  }

  const candidates: number[][] = [];
  if (seating === "two") {
    for (let table = 1; table <= rules.twoTops; table += 1) candidates.push([table]);
  } else {
    for (let table = 1; table + 1 <= rules.twoTops; table += 2) candidates.push([table, table + 1]);
  }

  let best: number[] | null = null;
  let bestSpread = -Infinity;
  let bestCentre = Infinity;
  for (const tables of candidates) {
    if (tables.some((table) => blocked.has(String(table)))) continue;
    const spread = Math.min(...tables.map((table) => distanceFrom(table, taken, rules)));
    const centre = Math.min(...tables.map((table) => Math.abs(table - rules.firstTable)));
    if (spread > bestSpread || (spread === bestSpread && centre < bestCentre)) {
      best = tables;
      bestSpread = spread;
      bestCentre = centre;
    }
  }
  return best?.map(String) ?? null;
};

/** Each unbroken stretch of free bar seats, by seat number. */
const freeBarRuns = (taken: Set<string>, rules: Rules): number[][] => {
  const runs: number[][] = [];
  let run: number[] = [];
  for (let seat = 1; seat <= rules.barSeats; seat += 1) {
    if (!taken.has(`B${seat}`)) {
      run.push(seat);
      continue;
    }
    if (run.length) runs.push(run);
    run = [];
  }
  if (run.length) runs.push(run);
  return runs;
};

/**
 * Adjacent bar seats for a party, one each, or null when no stretch of free
 * seats is long enough. The party takes the shortest stretch that fits, from
 * its low end, so a longer one stays whole for a bigger party.
 */
export const assignBarSeats = (party: number, taken: Set<string>, rules: Rules): string[] | null => {
  if (party < 1) return null;
  let best: number[] | null = null;
  for (const run of freeBarRuns(taken, rules)) {
    if (run.length >= party && (!best || run.length < best.length)) best = run;
  }
  return best?.slice(0, party).map((seat) => `B${seat}`) ?? null;
};

/** Where a party sits in the area it asked for; a full area never borrows from the other. */
export const seatParty = (
  area: Area,
  party: number,
  taken: Set<string>,
  rules: Rules,
  turning: Set<string> = new Set(),
): string[] | null =>
  area === "bar"
    ? assignBarSeats(party, taken, rules)
    : assignTables(seatingFor(party), taken, rules, turning);

/**
 * The table a Square ticket is named for, or null when it isn't one of ours.
 * Square names the 2-tops "* 5", the bar seats "Bar 2", the center 4-tops
 * "C1", and the communal tables by the numbers that follow the last 2-top
 * ("11", "12") — the same names the sheet uses.
 */
export const tableForTicket = (ticket: string, rules: Rules): string | null => {
  const match = ticket.toUpperCase().replace(/[^A-Z0-9]/g, "").match(/^(BAR|B|C)?(\d+)$/);
  if (!match) return null;
  const area = match[1];
  const number = Number(match[2]);
  const within = (count: number): boolean => number >= 1 && number <= count;
  if (area === "C") return within(rules.fourTops) ? `C${number}` : null;
  if (area) return within(rules.barSeats) ? `B${number}` : null;
  return within(rules.twoTops + rules.communalTables) ? String(number) : null;
};

/** The largest party a table or bar seat takes. */
const seatsAt = (table: string, rules: Rules): number => {
  if (table.startsWith("B")) return 1;
  if (table.startsWith("C")) return PAIR_SEATS;
  return Number(table) <= rules.twoTops ? 2 : rules.maxParty;
};

/**
 * The hold a walk-in takes when Square opens `ticket` at `start`, or null when
 * the ticket isn't a table or the party will be gone before the next seating
 * on `date`. Square doesn't say how many sat down, so the table is held as if
 * it were full.
 */
export const walkInAt = (ticket: string, date: string, start: number, rules: Rules): Booking | null => {
  const table = tableForTicket(ticket, rules);
  if (!table) return null;
  const party = seatsAt(table, rules);
  const area: Area = table.startsWith("B") ? "bar" : "dining";
  const end = start + holdForArea(area, party, rules);
  const seatedIntoService = slotsOn(date, rules).some((slot) => slot >= start && slot < end);
  return seatedIntoService ? { date, start, party, tables: [table] } : null;
};

/** A check open in Square: its order, its ticket name, and when it was opened in the restaurant's time. */
export type OpenTicket = { id: string; name: string; date: string; start: number };

/**
 * Squares `bookings` with the checks open in Square. `left` are the walk-ins
 * among them whose check has closed or moved to another table, and `seated`
 * are walk-ins that have no booking yet, each holding its table from when its
 * check was opened. A check opened within one seating of a booking on its
 * table is that booked party sitting down, so it seats nobody new.
 */
export const reconcileWalkIns = <Held extends Booking>(
  bookings: Held[],
  tickets: OpenTicket[],
  rules: Rules,
): { left: Held[]; seated: Booking[] } => {
  const open = new Map<string, Booking>();
  for (const ticket of tickets) {
    const walkIn = walkInAt(ticket.name, ticket.date, ticket.start, rules);
    if (walkIn) open.set(ticket.id, { ...walkIn, check: ticket.id });
  }

  const tracked = new Set<string>();
  const left: Held[] = [];
  const held: Booking[] = [];
  for (const booking of bookings) {
    if (!booking.check) {
      held.push(booking);
      continue;
    }
    const table = open.get(booking.check)?.tables[0];
    // Two requests arriving together can each write the same check down; the second copy is let go.
    if (table && booking.tables.includes(table) && !tracked.has(booking.check)) {
      tracked.add(booking.check);
      held.push(booking);
    } else {
      left.push(booking);
    }
  }

  const seated: Booking[] = [];
  for (const [check, walkIn] of open) {
    if (tracked.has(check)) continue;
    const alreadySeated = held.some(
      (booking) =>
        booking.date === walkIn.date &&
        booking.tables.includes(walkIn.tables[0]) &&
        Math.abs(booking.start - walkIn.start) < rules.slotMinutes,
    );
    if (alreadySeated) continue;
    seated.push(walkIn);
    held.push(walkIn);
  }
  return { left, seated };
};

/**
 * What each seating on `date` can still take. Seatings at or before
 * `earliest` are closed — pass the current time for today, -1 otherwise.
 */
export const availabilityOn = (
  date: string,
  bookings: Booking[],
  rules: Rules,
  earliest: number,
): SlotAvailability[] =>
  slotsOn(date, rules).map((time) => {
    const open = (area: Area, largest: number): number[] => {
      const parties: number[] = [];
      if (time <= earliest) return parties;
      for (let party = 1; party <= largest; party += 1) {
        const taken = occupiedAt(bookings, date, time, holdForArea(area, party, rules), rules);
        if (seatParty(area, party, taken, rules)) parties.push(party);
      }
      return parties;
    };
    return { time, dining: open("dining", rules.maxParty), bar: open("bar", rules.barSeats) };
  });

// ---- rules from the dinner object --------------------------------------------

type DinnerConfig = {
  slot_minutes: number | null;
  hold_minutes: number | null;
  bar_hold_minutes: number | null;
  weekends_ahead: number | null;
  two_tops: number | null;
  first_table: number | null;
  four_tops: number | null;
  communal_tables: number | null;
  bar_seats: number | null;
  max_party: number | null;
  large_party_min: number | null;
  seatings: { days: string | null; first: string | null; last: string | null }[];
  hold_overrides?: { parties: string | null; hold_minutes: number | null }[];
  closed_dates?: { date: string | null }[];
};

/** `"1-2"` → 1..2, `"5"` → 5..5, `"6+"` → 6 and up. */
export const parsePartyRange = (spec: string): { min: number; max: number } | null => {
  const match = spec.trim().match(/^(\d+)\s*(?:(\+)|[-–]\s*(\d+))?$/);
  if (!match) return null;
  const min = Number(match[1]);
  const max = match[2] ? Infinity : Number(match[3] ?? match[1]);
  return min >= 1 && max >= min ? { min, max } : null;
};

const whole = (value: number | null, fallback: number): number =>
  value != null && Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;

export const readRules = (dinner: DinnerConfig): Rules => {
  const seatings = new Map<number, { first: number; last: number }>();
  for (const window of dinner.seatings) {
    const first = parseHHMM(window.first ?? "");
    const last = parseHHMM(window.last ?? "");
    if (first == null || last == null || last < first) continue;
    for (const day of parseDays(window.days ?? "")) seatings.set(day, { first, last });
  }
  const holdOverrides: HoldOverride[] = [];
  for (const override of dinner.hold_overrides ?? []) {
    const range = parsePartyRange(override.parties ?? "");
    const minutes = override.hold_minutes;
    if (range && minutes != null && Number.isFinite(minutes) && minutes > 0) {
      holdOverrides.push({ ...range, minutes: Math.round(minutes) });
    }
  }
  const closedDates = new Set(
    (dinner.closed_dates ?? []).map((closed) => (closed.date ?? "").trim()).filter(isIsoDate),
  );
  const twoTops = whole(dinner.two_tops, 10);
  const communalTables = whole(dinner.communal_tables, 2);
  return {
    timezone: "America/Los_Angeles",
    slotMinutes: whole(dinner.slot_minutes, 30),
    holdMinutes: whole(dinner.hold_minutes, 90),
    barHoldMinutes: whole(dinner.bar_hold_minutes, whole(dinner.hold_minutes, 90)),
    holdOverrides,
    weekendsAhead: whole(dinner.weekends_ahead, 3),
    twoTops,
    firstTable: Math.min(twoTops, whole(dinner.first_table, Math.ceil(twoTops / 2))),
    fourTops: whole(dinner.four_tops, 0),
    communalTables,
    barSeats: whole(dinner.bar_seats, 0),
    maxParty: whole(dinner.max_party, 8),
    largePartyMin: whole(dinner.large_party_min, 6),
    seatings,
    closedDates,
  };
};

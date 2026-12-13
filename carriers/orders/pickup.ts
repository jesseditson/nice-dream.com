/**
 * Pickup times: every slot on each menu's Square hours, from the next one at
 * least prep_minutes away through order_ahead_days, minus closures. A slot
 * carries the menus that can be picked up then, so a cart can only take a time
 * every one of its menus shares.
 */

export const TIMEZONE = "America/Los_Angeles";

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/** One stretch of a menu's hours in Square: a weekday (0 is Sunday) and minutes after midnight. */
export type Period = { day: number; start: number; end: number };

export type MenuHours = { id: string; name: string; label?: string; periods: Period[] };

/** A closure from the online_order object; null from/until mean the start/end of the day. */
export type Closure = { date: string; from: number | null; until: number | null; menu: string; label: string };

export type PickupRules = { slotMinutes: number; prepMinutes: number; aheadDays: number; closures: Closure[] };

export type Slot = { time: string; label: string; menus: string[] };

export type PickupDay = { date: string; label: string; slots: Slot[] };

export const weekdayIndex = (name: string): number => WEEKDAYS.indexOf(name.trim().toUpperCase().slice(0, 3));

/** `"11:15"` or `"11:15:00"` → 675; anything else → null. */
export const parseClock = (value: string | null | undefined): number | null => {
  const match = (value ?? "").trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= 24 * 60 ? minutes : null;
};

export const hhmm = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export const clockLabel = (minutes: number): string => {
  const hours = Math.floor(minutes / 60) % 24;
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
};

const offsetMinutes = (at: Date): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"));
  return Math.round((wall - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
};

/** `"2026-12-11"` at `minutes` past midnight, restaurant time → that instant. */
export const localInstant = (date: string, minutes: number): Date => {
  const [year, month, day] = date.split("-").map(Number);
  const wall = Date.UTC(year, month - 1, day, Math.floor(minutes / 60), minutes % 60);
  const guess = wall - offsetMinutes(new Date(wall)) * 60_000;
  return new Date(wall - offsetMinutes(new Date(guess)) * 60_000);
};

/** The restaurant's date (`"YYYY-MM-DD"`) at an instant. */
export const localDate = (at: Date): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};

export const addDays = (date: string, days: number): string => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

export const weekdayOf = (date: string): number => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
};

/** `"2026-12-11"` → `"Friday, December 11"`. */
export const dateLabel = (date: string): string => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
};

export const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

const names = (menu: MenuHours): string[] => [menu.name, menu.label ?? ""].map((name) => name.trim().toLowerCase());

const closes = (closure: Closure, date: string, minutes: number, menu: MenuHours): boolean =>
  closure.date === date &&
  (closure.menu === "" || names(menu).includes(closure.menu.trim().toLowerCase())) &&
  (closure.from == null || minutes >= closure.from) &&
  (closure.until == null || minutes < closure.until);

export const pickupDays = (menus: MenuHours[], rules: PickupRules, now: Date = new Date()): PickupDay[] => {
  const today = localDate(now);
  const earliest = now.getTime() + rules.prepMinutes * 60_000;
  const step = Math.max(5, rules.slotMinutes);
  const days: PickupDay[] = [];
  for (let offset = 0; offset <= rules.aheadDays; offset++) {
    const date = addDays(today, offset);
    const weekday = weekdayOf(date);
    const open = new Map<number, string[]>();
    for (const menu of menus) {
      for (const period of menu.periods) {
        if (period.day !== weekday) continue;
        for (let minutes = period.start; minutes <= period.end; minutes += step) {
          if (rules.closures.some((closure) => closes(closure, date, minutes, menu))) continue;
          if (localInstant(date, minutes).getTime() < earliest) continue;
          const menuIds = open.get(minutes) ?? [];
          if (!menuIds.includes(menu.id)) menuIds.push(menu.id);
          open.set(minutes, menuIds);
        }
      }
    }
    if (!open.size) continue;
    const slots = [...open.entries()]
      .sort(([a], [b]) => a - b)
      .map(([minutes, menuIds]) => ({ time: hhmm(minutes), label: clockLabel(minutes), menus: menuIds }));
    days.push({ date, label: dateLabel(date), slots });
  }
  return days;
};

/** Whether `date` at `time` is a pickup time every one of `menuIds` shares. */
export const slotOpen = (days: PickupDay[], date: string, time: string, menuIds: string[]): boolean => {
  const slot = days.find((day) => day.date === date)?.slots.find((entry) => entry.time === time);
  return slot != null && menuIds.every((id) => slot.menus.includes(id));
};

/** Closures from today through the days ahead that the page lists, a day's labels joined once. */
export const upcomingClosures = (closures: Closure[], aheadDays: number, now: Date = new Date()) => {
  const today = localDate(now);
  const last = addDays(today, aheadDays);
  const byDate = new Map<string, Closure[]>();
  for (const closure of closures) {
    if (closure.date < today || closure.date > last) continue;
    byDate.set(closure.date, [...(byDate.get(closure.date) ?? []), closure]);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => {
      const whole = list.some((closure) => closure.menu === "" && closure.from == null && closure.until == null);
      const labels = [...new Set(list.map((closure) => closure.label).filter(Boolean))];
      return { date, label: dateLabel(date), whole_day: whole, note: labels.join(", ") };
    });
};

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A menu's Square hours in a line, e.g. "Thu–Sun, 11:15 AM – 2:30 PM"; runs of days with the same hours are joined. */
export const hoursLabel = (periods: Period[]): string => {
  const week = [1, 2, 3, 4, 5, 6, 0];
  const byHours = new Map<string, number[]>();
  for (const period of [...periods].sort((a, b) => week.indexOf(a.day) - week.indexOf(b.day))) {
    const hours = `${clockLabel(period.start)} – ${clockLabel(period.end)}`;
    const days = byHours.get(hours) ?? [];
    if (!days.includes(period.day)) days.push(period.day);
    byHours.set(hours, days);
  }
  return [...byHours.entries()]
    .map(([hours, days]) => {
      const runs: number[][] = [];
      for (const day of days) {
        const run = runs.at(-1);
        if (run && week.indexOf(day) === week.indexOf(run.at(-1)!) + 1) run.push(day);
        else runs.push([day]);
      }
      const daysText = runs
        .map((run) => (run.length > 2 ? `${SHORT_DAYS[run[0]]}–${SHORT_DAYS[run.at(-1)!]}` : run.map((day) => SHORT_DAYS[day]).join(", ")))
        .join(", ");
      return `${daysText}, ${hours}`;
    })
    .join("; ");
};

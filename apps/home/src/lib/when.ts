// Parse "fri 9pm", "tomorrow 8:30", "tonight 9", "in 2 hours", "dec 19 8pm" into a UTC timestamp,
// interpreting wall-clock times in a group's time zone. Pure: `now` is passed in.

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MAX_AHEAD_MS = 21 * 24 * 60 * 60 * 1000;

interface Wall {
  y: number;
  m: number; // 1-12
  d: number;
  h: number;
  min: number;
  dow: number; // 0 = Sunday
}

function wallClock(ms: number, tz: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  return {
    y: Number(get("year")),
    m: Number(get("month")),
    d: Number(get("day")),
    h: Number(get("hour")) % 24,
    min: Number(get("minute")),
    dow: DAYS.indexOf(get("weekday").toLowerCase().slice(0, 3)),
  };
}

/** Offset (ms) of `tz` from UTC at instant `ms`. */
function tzOffset(ms: number, tz: string): number {
  const w = wallClock(ms, tz);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.min) - Math.floor(ms / 60_000) * 60_000;
}

/** Convert a wall-clock time in `tz` to a UTC timestamp (handles DST by re-checking the offset). */
export function zonedToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const first = guess - tzOffset(guess, tz);
  return guess - tzOffset(first, tz);
}

function addDays(w: Wall, days: number): { y: number; m: number; d: number } {
  const dt = new Date(Date.UTC(w.y, w.m - 1, w.d + days));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function parseTime(token: string, defaultPm: boolean): { h: number; min: number } | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(token);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3];
  if (h > 23 || min > 59) return null;
  if (ap?.startsWith("p") && h < 12) h += 12;
  else if (ap?.startsWith("a") && h === 12) h = 0;
  else if (!ap && defaultPm && h >= 1 && h <= 11) h += 12; // "game night at 9" means 9pm
  return { h, min };
}

export function parseWhen(input: string, now: number, tz: string): number | null {
  let text = input.toLowerCase().replace(/[,.!?]/g, " ").replace(/\bat\b|\bon\b|\bthis\b/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;

  const rel = /^in (\d+|an?|one) ?(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)$/.exec(text);
  if (rel) {
    const n = /^\d+$/.test(rel[1]!) ? Number(rel[1]) : 1;
    const ms = rel[2]!.startsWith("h") ? n * 3_600_000 : n * 60_000;
    return ms > 0 && ms <= MAX_AHEAD_MS ? Math.round((now + ms) / 60_000) * 60_000 : null;
  }

  const today = wallClock(now, tz);
  let date: { y: number; m: number; d: number } | null = null;
  let explicitDay = false;

  // "tonight", "today", "tomorrow", weekday names, or "dec 19"
  const dayWord = /^(tonight|today|tomorrow|tmrw|tmr|(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*)\b ?/.exec(text);
  const monthDay = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]* (\d{1,2})(st|nd|rd|th)?\b ?/.exec(text);
  if (dayWord) {
    explicitDay = true;
    const w = dayWord[1]!;
    text = text.slice(dayWord[0].length);
    if (w === "tonight" || w === "today") date = addDays(today, 0);
    else if (w.startsWith("tom") || w.startsWith("tm")) date = addDays(today, 1);
    else {
      const dow = DAYS.indexOf(w.slice(0, 3));
      date = addDays(today, (dow - today.dow + 7) % 7);
    }
  } else if (monthDay) {
    explicitDay = true;
    text = text.slice(monthDay[0].length);
    const month = MONTHS.indexOf(monthDay[1]!.slice(0, 3)) + 1;
    const day = Number(monthDay[2]);
    const year = month < today.m || (month === today.m && day < today.d) ? today.y + 1 : today.y;
    date = { y: year, m: month, d: day };
  }

  const timeText = text.trim() || (explicitDay ? "8pm" : "");
  const time = parseTime(timeText.replace(/\s+/g, ""), true);
  if (!time) return null;

  date ??= addDays(today, 0);
  let at = zonedToUtc(date.y, date.m, date.d, time.h, time.min, tz);
  if (at <= now) {
    if (dayWord && /^(sun|mon|tue|wed|thu|fri|sat)/.test(dayWord[1]!)) {
      // "fri 9pm" said on Friday at 10pm means next Friday.
      const next = addDays({ ...today, ...date, h: 0, min: 0, dow: 0 }, 7);
      at = zonedToUtc(next.y, next.m, next.d, time.h, time.min, tz);
    } else if (!explicitDay) {
      const next = addDays(today, 1);
      at = zonedToUtc(next.y, next.m, next.d, time.h, time.min, tz);
    } else {
      return null; // "today 9am" when it's already noon
    }
  }
  return at - now <= MAX_AHEAD_MS ? at : null;
}

export function formatWhen(ms: number, tz: string, now?: number): string {
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(ms);
  if (now !== undefined) {
    const a = wallClock(now, tz);
    const b = wallClock(ms, tz);
    const sameDay = a.y === b.y && a.m === b.m && a.d === b.d;
    if (sameDay) return `tonight at ${time}`;
    const tmrw = addDays(a, 1);
    if (tmrw.y === b.y && tmrw.m === b.m && tmrw.d === b.d) return `tomorrow at ${time}`;
  }
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(ms);
  return `${day} at ${time}`;
}

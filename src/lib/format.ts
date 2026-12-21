/** UK formatting helpers: Europe/London, DD/MM/YYYY, 24-hour clock. */
export const TZ = "Europe/London";

const dateFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric" });

export const fmtDate = (d: Date | string | null | undefined) => (d ? dateFmt.format(new Date(d)) : "—");
export const fmtTime = (d: Date | string | null | undefined) => (d ? timeFmt.format(new Date(d)) : "—");
export const fmtDateTime = (d: Date | string | null | undefined) => (d ? `${fmtDate(d)} ${fmtTime(d)}` : "—");
export const fmtDay = (d: Date | string | null | undefined) => (d ? dayFmt.format(new Date(d)) : "—");

export const fmtQty = (n: number | string | null | undefined, unit?: string) => {
  if (n === null || n === undefined) return "—";
  const v = Number(n);
  const s = Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, "");
  return unit && unit !== "each" ? `${s} ${unit}` : s;
};

/**
 * Convert a <input type="datetime-local"> value (wall-clock London time) to a Date.
 * Handles BST/GMT by finding the offset London has at that wall-clock time.
 */
export function londonLocalToDate(local: string): Date {
  const [d, t] = local.split("T");
  const [y, m, day] = d.split("-").map(Number);
  const [hh, mm] = (t ?? "00:00").split(":").map(Number);
  const guess = Date.UTC(y, m - 1, day, hh, mm);
  const offset = (ms: number) => {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms));
    const g = (k: string) => Number(parts.find((p) => p.type === k)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute")) - ms;
  };
  return new Date(guess - offset(guess - offset(guess)));
}

/** Date → value for <input type="datetime-local"> in London time. */
export function dateToLondonLocal(d: Date | string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(d));
  const g = (k: string) => parts.find((p) => p.type === k)!.value;
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}

const whenFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
/** Short, for headings and cards: "Sun 27 Dec, 10:00". */
export const fmtWhen = (d: Date | string) => `${whenFmt.format(new Date(d)).replace(",", "")}, ${fmtTime(d)}`;

/**
 * Pure availability maths (no database). Intervals are half-open [start, end):
 * a booking ending at 12:00 does NOT overlap one starting at 12:00.
 */
export interface Interval {
  start: Date;
  end: Date;
  quantity: number;
}

/**
 * Maximum simultaneous demand from `bookings`, considering only the part of
 * each booking that falls inside `window`.
 */
export function peakDemand(bookings: Interval[], window: { start: Date; end: Date }): number {
  const ws = window.start.getTime();
  const we = window.end.getTime();
  const points: { t: number; d: number }[] = [];
  for (const b of bookings) {
    const s = Math.max(b.start.getTime(), ws);
    const e = Math.min(b.end.getTime(), we);
    if (s >= e || b.quantity <= 0) continue; // no overlap with window
    points.push({ t: s, d: b.quantity }, { t: e, d: -b.quantity });
  }
  // Ends sort before starts at the same instant (half-open intervals).
  points.sort((a, b) => a.t - b.t || a.d - b.d);
  let cur = 0;
  let peak = 0;
  for (const p of points) {
    cur += p.d;
    if (cur > peak) peak = cur;
  }
  return round3(peak);
}

/** Quantity still free during `window` given capacity and existing bookings. */
export function freeQuantity(capacity: number, bookings: Interval[], window: { start: Date; end: Date }): number {
  return round3(Math.max(0, capacity - peakDemand(bookings, window)));
}

export const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function overlaps(a: { start: Date; end: Date }, b: { start: Date; end: Date }) {
  return a.start < b.end && b.start < a.end;
}

/** Multiply out kit components (already flattened) by a kit quantity. */
export function scaleComponents<T extends { quantity: number }>(components: T[], times: number): T[] {
  return components.map((c) => ({ ...c, quantity: round3(c.quantity * times) }));
}

/** Combine requirement lines per product while keeping where each came from. */
export function consolidate<T extends { productId: string; quantity: number; sourceLabel: string | null }>(
  lines: T[],
): { productId: string; quantity: number; sources: { label: string; quantity: number }[] }[] {
  const map = new Map<string, { productId: string; quantity: number; sources: { label: string; quantity: number }[] }>();
  for (const l of lines) {
    const e = map.get(l.productId) ?? { productId: l.productId, quantity: 0, sources: [] };
    e.quantity = round3(e.quantity + l.quantity);
    e.sources.push({ label: l.sourceLabel ?? "Added directly", quantity: l.quantity });
    map.set(l.productId, e);
  }
  return [...map.values()];
}

import { describe, expect, it } from "vitest";
import { consolidate, freeQuantity, peakDemand } from "@/server/services/availability-core";

const d = (s: string) => new Date(`2027-01-01T${s}:00Z`);
const iv = (s: string, e: string, quantity: number) => ({ start: d(s), end: d(e), quantity });

describe("peakDemand (spec test 5)", () => {
  const window = { start: d("08:00"), end: d("20:00") };

  it("does not sum bookings that do not overlap each other", () => {
    const bookings = [iv("09:00", "11:00", 6), iv("13:00", "15:00", 6)];
    expect(peakDemand(bookings, window)).toBe(6);
    expect(freeQuantity(10, bookings, window)).toBe(4); // +4 allowed, +5 not
  });

  it("sums genuinely overlapping bookings", () => {
    expect(peakDemand([iv("09:00", "12:00", 6), iv("11:00", "15:00", 3)], window)).toBe(9);
  });

  it("treats touching intervals as non-overlapping (half-open)", () => {
    expect(peakDemand([iv("09:00", "12:00", 6), iv("12:00", "15:00", 6)], window)).toBe(6);
  });

  it("ignores bookings outside the window", () => {
    expect(peakDemand([iv("06:00", "08:00", 9), iv("20:00", "22:00", 9)], window)).toBe(0);
  });
});

describe("consolidate (spec test 3)", () => {
  it("combines the same product from several kits and keeps sources", () => {
    const out = consolidate([
      { productId: "xlr", quantity: 4, sourceLabel: "Small PA" },
      { productId: "xlr", quantity: 2, sourceLabel: "Band mics" },
      { productId: "xlr", quantity: 1, sourceLabel: null },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].quantity).toBe(7);
    expect(out[0].sources.map((s) => s.label)).toEqual(["Small PA", "Band mics", "Added directly"]);
  });
});

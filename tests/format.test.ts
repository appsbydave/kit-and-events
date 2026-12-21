import { describe, expect, it } from "vitest";
import { dateToLondonLocal, fmtDateTime, londonLocalToDate } from "@/lib/format";

describe("UK date handling", () => {
  it("formats as DD/MM/YYYY 24h in London time", () => {
    expect(fmtDateTime("2027-07-01T13:05:00Z")).toBe("01/07/2027 14:05"); // BST
    expect(fmtDateTime("2027-01-01T13:05:00Z")).toBe("01/01/2027 13:05"); // GMT
  });
  it("round-trips datetime-local values across BST/GMT", () => {
    expect(londonLocalToDate("2027-07-01T14:05").toISOString()).toBe("2027-07-01T13:05:00.000Z");
    expect(londonLocalToDate("2027-01-01T14:05").toISOString()).toBe("2027-01-01T14:05:00.000Z");
    expect(dateToLondonLocal("2027-07-01T13:05:00Z")).toBe("2027-07-01T14:05");
  });
});

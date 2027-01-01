import { describe, expect, it } from "vitest";
import { computeQueuePosition } from "../src/queue";

describe("computeQueuePosition", () => {
  it("returns 1000 for an empty queue", () => {
    expect(computeQueuePosition(null, null)).toBe(1000);
  });

  it("inserts at head using next / 2 for positive next and next - 1000 otherwise", () => {
    expect(computeQueuePosition(null, 1000)).toBe(500);
    expect(computeQueuePosition(null, 0)).toBe(-1000);
    expect(computeQueuePosition(null, -500)).toBe(-1500);
  });

  it("inserts at tail using prev + 1000", () => {
    expect(computeQueuePosition(1000, null)).toBe(2000);
  });

  it("inserts between 1000 and 2000 at 1500", () => {
    expect(computeQueuePosition(1000, 2000)).toBe(1500);
  });

  it.each([
    { label: "NaN prev", prev: Number.NaN, next: 1000 },
    { label: "Infinity next", prev: 1000, next: Number.POSITIVE_INFINITY },
    { label: "equal bounds", prev: 1000, next: 1000 },
    { label: "inverted bounds", prev: 2000, next: 1000 },
    {
      label: "exhausted midpoint precision",
      prev: 1,
      next: 1 + Number.EPSILON,
    },
    { label: "head precision underflow", prev: null, next: -1e20 },
    { label: "tail precision overflow", prev: 1e20, next: null },
  ])("throws RangeError on $label", ({ prev, next }) => {
    expect(() => computeQueuePosition(prev, next)).toThrow(RangeError);
  });
});

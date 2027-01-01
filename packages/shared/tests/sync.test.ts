import { describe, expect, it } from "vitest";
import { computePlaybackPosition } from "../src/sync";

describe("computePlaybackPosition", () => {
  it("adds elapsed seconds when PLAYING", () => {
    expect(
      computePlaybackPosition({
        state: "PLAYING",
        positionSec: 120,
        updatedAtMs: 10_000,
        serverNowMs: 15_500,
      }),
    ).toBe(125.5);
  });

  it("returns positionSec unchanged when PAUSED", () => {
    expect(
      computePlaybackPosition({
        state: "PAUSED",
        positionSec: 45,
        updatedAtMs: 10_000,
        serverNowMs: 25_000,
      }),
    ).toBe(45);
  });

  it("clamps negative positionSec and clock skew to 0", () => {
    expect(
      computePlaybackPosition({
        state: "PAUSED",
        positionSec: -10,
        updatedAtMs: 10_000,
        serverNowMs: 15_000,
      }),
    ).toBe(0);

    expect(
      computePlaybackPosition({
        state: "PLAYING",
        positionSec: 30,
        updatedAtMs: 20_000,
        serverNowMs: 15_000,
      }),
    ).toBe(30);
  });

  it("clamps upper bound when durationSec is provided", () => {
    expect(
      computePlaybackPosition({
        state: "PLAYING",
        positionSec: 95,
        updatedAtMs: 10_000,
        serverNowMs: 20_000,
        durationSec: 100,
      }),
    ).toBe(100);
  });

  it.each([
    {
      label: "NaN positionSec",
      input: {
        state: "PLAYING" as const,
        positionSec: Number.NaN,
        updatedAtMs: 0,
        serverNowMs: 0,
      },
    },
    {
      label: "Infinity updatedAtMs",
      input: {
        state: "PLAYING" as const,
        positionSec: 0,
        updatedAtMs: Number.POSITIVE_INFINITY,
        serverNowMs: 0,
      },
    },
    {
      label: "NaN serverNowMs",
      input: {
        state: "PLAYING" as const,
        positionSec: 0,
        updatedAtMs: 0,
        serverNowMs: Number.NaN,
      },
    },
    {
      label: "negative durationSec",
      input: {
        state: "PAUSED" as const,
        positionSec: 0,
        updatedAtMs: 0,
        serverNowMs: 0,
        durationSec: -1,
      },
    },
    {
      label: "Infinity durationSec",
      input: {
        state: "PAUSED" as const,
        positionSec: 0,
        updatedAtMs: 0,
        serverNowMs: 0,
        durationSec: Number.POSITIVE_INFINITY,
      },
    },
  ])("throws RangeError on $label", ({ input }) => {
    expect(() => computePlaybackPosition(input)).toThrow(RangeError);
  });
});

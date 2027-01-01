export type PlaybackState = "PLAYING" | "PAUSED";

export interface ComputePlaybackPositionInput {
  state: PlaybackState;
  positionSec: number;
  updatedAtMs: number;
  serverNowMs: number;
  durationSec?: number;
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`);
  }
}

export function computePlaybackPosition(
  input: ComputePlaybackPositionInput,
): number {
  const { state, positionSec, updatedAtMs, serverNowMs, durationSec } = input;
  assertFinite(positionSec, "positionSec");
  assertFinite(updatedAtMs, "updatedAtMs");
  assertFinite(serverNowMs, "serverNowMs");
  if (durationSec !== undefined) {
    assertFinite(durationSec, "durationSec");
    if (durationSec < 0) {
      throw new RangeError("durationSec must be non-negative");
    }
  }

  const base = Math.max(0, positionSec);
  const raw =
    state === "PLAYING"
      ? base + Math.max(0, serverNowMs - updatedAtMs) / 1000
      : base;

  if (!Number.isFinite(raw)) {
    throw new RangeError("Computed playback position overflowed");
  }

  return durationSec !== undefined ? Math.min(raw, durationSec) : raw;
}

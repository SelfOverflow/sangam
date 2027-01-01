export const QUEUE_INDEX_STEP = 1000;

function assertFinite(value: number | null, label: string): void {
  if (value !== null && !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number or null`);
  }
}

export function computeQueuePosition(
  prev: number | null,
  next: number | null,
): number {
  assertFinite(prev, "prev");
  assertFinite(next, "next");

  if (prev === null && next === null) return QUEUE_INDEX_STEP;

  if (prev === null && next !== null) {
    const pos = next > 0 ? next / 2 : next - QUEUE_INDEX_STEP;
    if (!Number.isFinite(pos) || pos >= next) {
      throw new RangeError("Queue index precision exhausted");
    }
    return pos;
  }

  if (prev !== null && next === null) {
    const pos = prev + QUEUE_INDEX_STEP;
    if (!Number.isFinite(pos) || pos <= prev) {
      throw new RangeError("Queue index precision exhausted");
    }
    return pos;
  }

  const lower = prev as number;
  const upper = next as number;
  if (lower >= upper) {
    throw new RangeError("prev must be less than next");
  }

  // Avoid overflow from (lower + upper) / 2 on large magnitudes.
  const midpoint = lower + (upper - lower) / 2;
  if (!Number.isFinite(midpoint) || midpoint <= lower || midpoint >= upper) {
    throw new RangeError("Queue index precision exhausted");
  }
  return midpoint;
}

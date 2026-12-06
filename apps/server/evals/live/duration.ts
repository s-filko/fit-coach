const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** `30m`, `2.5h`, `3d` → milliseconds. Anything else throws. */
export function durationMs(spec: string): number {
  const m = /^(\d+(?:\.\d+)?)([mhd])$/.exec(spec);
  if (m === null) {
    throw new Error(`Invalid duration "${spec}" (expected <number><m|h|d>, e.g. 30m, 2.5h, 3d)`);
  }
  return Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
}

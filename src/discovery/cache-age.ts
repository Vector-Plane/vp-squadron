// Neither clock alone accounts for both suspension and wall-clock changes.
export function cacheTime() {
  return { activeMs: performance.now(), wallMs: Date.now() };
}

export type CacheTime = ReturnType<typeof cacheTime>;
export const patienceMs = 8000;

export function cacheAge(start: CacheTime, now = cacheTime()) {
  const wall = now.wallMs - start.wallMs;
  const active = now.activeMs - start.activeMs;
  return wall >= 0 && active >= 0 ? Math.max(wall, active) : Infinity;
}

export function comparisonRemaining(start: CacheTime) {
  const ms = Math.floor(patienceMs - cacheAge(start));
  if (!Number.isFinite(ms) || ms < 1) throw new Error("Comparison expired");
  return ms;
}

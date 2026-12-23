// Clock port: now() -> ISO-8601 UTC string.
export function createSystemClock() {
  return { now: () => new Date().toISOString() };
}

export function createFixedClock(iso) {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) throw new TypeError(`fixed clock needs an ISO-8601 time, got ${JSON.stringify(iso)}`);
  const value = parsed.toISOString();
  return { now: () => value };
}

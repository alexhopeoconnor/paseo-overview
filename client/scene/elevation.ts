export type ProjectRelation = "full-view" | "foreground" | "background";

/** Exact elapsed-time exponential, so frame cadence cannot change the approach. */
export function advanceElevation(current: number, target: number, elapsedSeconds: number, responseRate = 1): number {
  const from = Number.isFinite(current) ? current : target;
  const to = Number.isFinite(target) ? target : from;
  const seconds = Number.isFinite(elapsedSeconds) ? Math.max(0, elapsedSeconds) * Math.max(0.1, Math.min(2, responseRate)) : 0;
  if (!seconds || from === to) return from;
  const next = from + (to - from) * (1 - Math.exp(-seconds / (to > from ? 0.7 : 1.2)));
  return Math.abs(next - to) < 0.00001 ? to : next;
}

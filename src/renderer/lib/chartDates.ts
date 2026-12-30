// Dates for charts: "5 Dec", "Sat 5 Dec". Written out by hand rather than by
// the PC's locale, so a counter PC set to US English can't show 12/05 for
// 5 December.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y ?? 0, m ?? 1, d ?? 1];
}

/** 0 = Sunday, from a YYYY-MM-DD calendar date. */
export function weekdayOf(date: string): number {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** 2026-12-05 → "5 Dec". */
export function dayMonth(date: string): string {
  const [, m, d] = parts(date);
  return `${d} ${MONTHS[m - 1] ?? ''}`;
}

/** 2026-12-05 → "Sat 5 Dec". */
export function weekdayDayMonth(date: string): string {
  return `${WEEKDAYS[weekdayOf(date)]} ${dayMonth(date)}`;
}

/** "5 Dec", or "1 Dec to 30 Dec". */
export function dayRange(from: string, to: string): string {
  return from === to ? dayMonth(from) : `${dayMonth(from)} to ${dayMonth(to)}`;
}

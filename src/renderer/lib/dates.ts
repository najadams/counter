// Dates the way they're read in Ghana: "30 Dec 2026, 14:05". Written out by
// hand rather than by the PC's locale, so a counter PC set to US English
// can't show 12/05 for 5 December.
import { dayMonth } from './chartDates';

const two = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

type When = string | number | Date;

/** "30 Dec 2026", on this PC's calendar. */
export function formatDate(when: When): string {
  const d = new Date(when);
  return Number.isNaN(d.getTime()) ? '—' : `${dayMonth(localDay(d))} ${d.getFullYear()}`;
}

/** "14:05". */
export function formatTime(when: When): string {
  const d = new Date(when);
  return Number.isNaN(d.getTime()) ? '—' : `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** When a wait is over, rounded up: a lock that ends at 08:17:35 reads 08:18. */
export function formatTimeOver(when: When): string {
  return formatTime(new Date(when).getTime() + 59_999);
}

/** "30 Dec 2026, 14:05". */
export function formatDateTime(when: When): string {
  const date = formatDate(when);
  return date === '—' ? date : `${date}, ${formatTime(when)}`;
}

import { describe, expect, it } from 'vitest';
import { channelLabel, codeLabel, paymentLabel, roleLabel } from './labels';
import { formatDate, formatDateTime, formatTime } from './dates';

describe('words for stored codes', () => {
  it('names the codes people see, and spells out any it does not know', () => {
    expect(roleLabel('COUNTER')).toBe('Cashier');
    expect(roleLabel('OWNER')).toBe('Owner');
    expect(channelLabel('WALK_IN')).toBe('Walk-in');
    expect(paymentLabel('CREDIT')).toBe('Pay later');
    expect(paymentLabel('CHEQUE')).toBe('Cheque');
    expect(codeLabel('SALE_COMPLETED')).toBe('Sale completed');
  });
});

describe('dates', () => {
  it('puts the day first whatever the PC locale, on a 24-hour clock', () => {
    const when = new Date(2026, 11, 5, 9, 7);
    expect(formatDate(when)).toBe('5 Dec 2026');
    expect(formatTime(when)).toBe('09:07');
    expect(formatDateTime(when.toISOString())).toBe('5 Dec 2026, 09:07');
  });

  it('shows a dash for a date it cannot read', () => {
    expect(formatDateTime('not a date')).toBe('—');
  });
});

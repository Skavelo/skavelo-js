import { describe, expect, it } from 'vitest';
import { displayValue } from './action-values';

const now = new Date('2026-11-28T09:00:00Z');
const ny = { locale: 'en-US', timeZone: 'America/New_York', now };

describe('displayValue', () => {
  it('shows a date and time on the visitor’s clock', () => {
    expect(displayValue('2026-12-01T14:00:00-05:00', ny)).toBe('Tue, Dec 1, 2:00 PM');
    // Sent in UTC, read in New York: the same moment, 9 AM there.
    expect(displayValue('2026-12-01T14:00:00+00:00', ny)).toBe('Tue, Dec 1, 9:00 AM');
    expect(displayValue('2026-12-01T14:00:00Z', ny)).toBe('Tue, Dec 1, 9:00 AM');
  });

  it('adds the year only when it isn’t this year', () => {
    expect(displayValue('2027-01-05T10:30:00-05:00', ny)).toBe('Tue, Jan 5, 2027, 10:30 AM');
    expect(displayValue('2027-01-05', ny)).toBe('Tue, Jan 5, 2027');
  });

  it('shows a date alone as that day, wherever the visitor is', () => {
    expect(displayValue('2026-12-31', ny)).toBe('Thu, Dec 31');
    expect(displayValue('2026-12-31', { ...ny, timeZone: 'Pacific/Kiritimati' })).toBe('Thu, Dec 31');
  });

  it('says Yes and No, and leaves everything else as it is', () => {
    expect(displayValue(true)).toBe('Yes');
    expect(displayValue(false)).toBe('No');
    expect(displayValue('Marcus Bell')).toBe('Marcus Bell');
    expect(displayValue(45)).toBe('45');
    expect(displayValue('2026-13-45')).toBe('2026-13-45');
    expect(displayValue('ORD-4912')).toBe('ORD-4912');
  });
});

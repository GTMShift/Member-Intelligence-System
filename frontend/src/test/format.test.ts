import { describe, expect, it } from 'vitest';
import { formatPhone, latestTimestamp } from '../utils/format';

describe('formatPhone', () => {
  it('formats US numbers consistently whatever way they were typed', () => {
    expect(formatPhone('3094453225')).toBe('+1 (309) 445-3225');
    expect(formatPhone('+13094453225')).toBe('+1 (309) 445-3225');
    expect(formatPhone('(309) 445-3225')).toBe('+1 (309) 445-3225');
    expect(formatPhone('1-309-445-3225')).toBe('+1 (309) 445-3225');
    expect(formatPhone(' 309.445.3225 ')).toBe('+1 (309) 445-3225');
  });

  it('keeps an extension', () => {
    expect(formatPhone('309-445-3225 ext. 12')).toBe('+1 (309) 445-3225 ext. 12');
  });

  it('leaves international and unrecognized numbers unchanged', () => {
    expect(formatPhone('+44 20 7946 0958')).toBe('+44 20 7946 0958');
    expect(formatPhone('+91 98765 43210')).toBe('+91 98765 43210');
    expect(formatPhone('12345')).toBe('12345');
  });

  it('returns null for empty values', () => {
    expect(formatPhone(null)).toBeNull();
    expect(formatPhone(undefined)).toBeNull();
    expect(formatPhone('   ')).toBeNull();
  });
});

describe('latestTimestamp', () => {
  it('returns the most recent valid timestamp', () => {
    expect(latestTimestamp('2026-06-10T09:15:00Z', '2026-07-01T00:00:00Z')).toBe('2026-07-01T00:00:00Z');
    expect(latestTimestamp(null, '2026-06-10T09:15:00Z', 'not a date')).toBe('2026-06-10T09:15:00Z');
    expect(latestTimestamp(null, undefined)).toBeNull();
  });
});

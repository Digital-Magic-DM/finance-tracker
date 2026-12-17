import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseDateSafe, parseLocalDateBoundaryMs, toLocalDateKey } from './date.util.ts';

describe('date.util', () => {
  it('formats local dates cleanly without UTC shift', () => {
    const lateNight = new Date(2026, 11, 16, 0, 15, 0); // 00:15 local time
    assert.equal(toLocalDateKey(lateNight), '2026-12-16');
  });

  it('parses YYYY-MM-DD as local midnight rather than UTC', () => {
    const startMs = parseLocalDateBoundaryMs('2026-12-16', false)!;
    const endMs = parseLocalDateBoundaryMs('2026-12-16', true)!;
    const startDate = new Date(startMs);
    const endDate = new Date(endMs);
    assert.equal(startDate.getFullYear(), 2026);
    assert.equal(startDate.getMonth(), 11);
    assert.equal(startDate.getDate(), 16);
    assert.equal(startDate.getHours(), 0);
    assert.equal(endDate.getHours(), 23);
    assert.equal(endDate.getMinutes(), 59);
  });

  it('handles Firestore Timestamp seconds=0 safely', () => {
    const parsed = parseDateSafe({ seconds: 0 });
    assert.ok(parsed instanceof Date);
    assert.equal(parsed.getTime(), 0);
  });
});

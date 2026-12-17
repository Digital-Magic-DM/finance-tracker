import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultVisibilityMap,
  normalizeVisibilityMap,
  selectMobileNavSections,
} from './section-visibility.util.ts';

describe('section-visibility.util', () => {
  it('enables core sections by default and keeps optional market watch off until enabled', () => {
    const map = createDefaultVisibilityMap();
    assert.equal(map.market, false);
    assert.equal(map.dashboard, true);
    assert.equal(map.assets, true);
    assert.equal(map.settings, true);
  });

  it('keeps locked sections (dashboard, settings) always true during normalization', () => {
    const map = normalizeVisibilityMap({
      dashboard: false,
      settings: false,
      emi: false,
      sip: false,
    });

    assert.equal(map.dashboard, true);
    assert.equal(map.settings, true);
    assert.equal(map.emi, false);
    assert.equal(map.sip, false);
    assert.equal(map.assets, true);
  });

  it('backfills mobile primary nav tabs when default tabs are hidden', () => {
    const map = normalizeVisibilityMap({
      transactions: false,
      analytics: false,
    });

    const { primary, hasOverflow } = selectMobileNavSections(map);
    assert.deepEqual(
      primary.map((s) => s.id),
      ['dashboard', 'assets', 'sip', 'goals']
    );
    assert.equal(hasOverflow, true);
  });
});

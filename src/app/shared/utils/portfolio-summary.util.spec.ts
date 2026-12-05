import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Asset } from '../../models/finance.models';
import {
  computePortfolioSummary,
  getAssetInrCost,
  getAssetInrDayGain,
  getAssetInrValue,
  getAssetNativeValue,
  hasAssetDayChange,
  isNonMarketAssetType,
} from './portfolio-summary.util.ts';

function makeAsset(overrides: Partial<Asset> & Pick<Asset, 'id' | 'name' | 'type'>): Asset {
  return {
    quantity: 1,
    buyPrice: 100,
    currentPrice: 100,
    ...overrides,
  };
}

describe('portfolio-summary.util', () => {
  it('converts USD equity current value and cost consistently with getFxRate', () => {
    const usdToInr = 85;
    const itc = makeAsset({
      id: '1',
      name: 'ITC LIMITED',
      type: 'Stock' as Asset['type'],
      quantity: 100,
      buyPrice: 303.83,
      currentPrice: 299,
      dailyChange: -1.48,
    });
    const sgb = makeAsset({
      id: '2',
      name: '2.50%GOLDBONDS2031SR-IV',
      type: 'Stock' as Asset['type'],
      quantity: 1,
      buyPrice: 5561,
      currentPrice: 12900,
      dailyChange: 2.62,
    });
    const alphabet = makeAsset({
      id: '3',
      name: 'Alphabet Class C',
      type: 'USStock' as Asset['type'],
      currency: 'USD',
      quantity: 0.287947,
      buyPrice: 290.61,
      currentPrice: 288.49,
      dailyChange: 0,
    });
    const savings = makeAsset({
      id: '4',
      name: 'HDFC Savings',
      type: 'SavingsAccount' as Asset['type'],
      quantity: 1,
      buyPrice: 0,
      currentPrice: 31236,
      dailyChange: 5, // stale/ignored on non-market asset
    });

    const summary = computePortfolioSummary([itc, sgb, alphabet, savings], (a) =>
      a.type === ('USStock' as Asset['type']) || a.currency === 'USD' ? usdToInr : 1,
    );

    const expectedAlphabetValueInr = 0.287947 * 288.49 * usdToInr;
    const expectedAlphabetCostInr = 0.287947 * 290.61 * usdToInr;
    const expectedCurrent = 29900 + 12900 + expectedAlphabetValueInr + 31236;
    const expectedInvested = 30383 + 5561 + expectedAlphabetCostInr + 31236;

    assert.ok(Math.abs(summary.currentValue - expectedCurrent) < 1e-6);
    assert.ok(Math.abs(summary.investedValue - expectedInvested) < 1e-6);
    assert.ok(Math.abs(summary.totalGain - (expectedCurrent - expectedInvested)) < 1e-6);
    // Gains (+7339 from SGB minus -483 from ITC minus ~52 INR from Alphabet) must stay net positive
    assert.ok(summary.totalGain > 6700);
    // Savings dailyChange must be excluded from 1D returns
    const expectedDay = 100 * 299 * (-1.48 / 100) + 1 * 12900 * (2.62 / 100);
    assert.ok(Math.abs(summary.dayGain - expectedDay) < 1e-6);
  });

  it('falls back to buyPrice for unpriced market assets so unrealized gain stays zero', () => {
    const unpricedStock = makeAsset({
      id: '10',
      name: 'Manual Equity',
      type: 'Stock' as Asset['type'],
      quantity: 10,
      buyPrice: 250,
      currentPrice: 0,
    });

    assert.equal(getAssetNativeValue(unpricedStock), 2500);
    assert.equal(getAssetInrValue(unpricedStock, 1), 2500);
    assert.equal(getAssetInrCost(unpricedStock, 1), 2500);

    const summary = computePortfolioSummary([unpricedStock]);
    assert.equal(summary.currentValue, 2500);
    assert.equal(summary.investedValue, 2500);
    assert.equal(summary.totalGain, 0);
    assert.equal(summary.totalGainPct, 0);
  });

  it('excludes non-market assets from day-change reporting even if dailyChange is populated', () => {
    const fd = makeAsset({
      id: '20',
      name: 'SBI FD',
      type: 'FixedDeposit' as Asset['type'],
      quantity: 1,
      buyPrice: 50000,
      currentPrice: 50000,
      dailyChange: 1.5,
    });

    assert.equal(isNonMarketAssetType(fd), true);
    assert.equal(hasAssetDayChange(fd), false);
    assert.equal(getAssetInrDayGain(fd, 1), 0);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type Asset, AssetType, type PortfolioSnapshot } from '../../models/finance.models.ts';
import { buildSegmentNetWorthPoints } from './snapshot-points.util.ts';

function makeAsset(partial: Partial<Asset> & Pick<Asset, 'name' | 'type'>): Asset {
  return {
    quantity: 1,
    buyPrice: 100,
    currentPrice: 110,
    currency: 'INR',
    purchaseDate: new Date('2026-01-10'),
    ...partial,
  };
}

describe('buildSegmentNetWorthPoints', () => {
  const snapshots: PortfolioSnapshot[] = [
    {
      date: '2026-02-01',
      netWorth: 90000,
      totalAssets: 100000,
      totalLiabilities: 10000,
      totalInvested: 80000,
      totalProfit: 20000,
      breakdown: {
        [AssetType.Stock]: 50000,
        [AssetType.MutualFund]: 30000,
        [AssetType.Bond]: 20000,
      },
    },
    {
      date: '2026-03-01',
      netWorth: 110000,
      totalAssets: 120000,
      totalLiabilities: 10000,
      totalInvested: 95000,
      totalProfit: 25000,
      breakdown: {
        [AssetType.Stock]: 55000,
        [AssetType.MutualFund]: 35000,
        [AssetType.Bond]: 20000,
        [AssetType.SavingsAccount]: 10000,
      },
    },
  ];

  const stockAsset = makeAsset({
    name: 'TCS',
    type: AssetType.Stock,
    quantity: 10,
    buyPrice: 4000,
    currentPrice: 6000,
    purchaseDate: new Date('2026-01-15'),
  });

  const mfAsset = makeAsset({
    name: 'Nifty 50 Index',
    type: AssetType.MutualFund,
    quantity: 100,
    buyPrice: 250,
    currentPrice: 380,
    purchaseDate: new Date('2026-01-20'),
  });

  const bondAsset = makeAsset({
    name: 'REC Bond',
    type: AssetType.Bond,
    quantity: 2,
    buyPrice: 10000,
    currentPrice: 10000,
    purchaseDate: new Date('2026-01-25'),
  });

  const bankAsset = makeAsset({
    name: 'HDFC Savings',
    type: AssetType.SavingsAccount,
    quantity: 1,
    buyPrice: 12000,
    currentPrice: 12000,
    purchaseDate: new Date('2026-02-15'),
  });

  it('uses MutualFund breakdown instead of total portfolio value for mutual_funds segment', () => {
    const pts = buildSegmentNetWorthPoints(snapshots, [mfAsset], {
      segmentTypes: [AssetType.MutualFund],
      todayStr: '2026-03-15',
    });

    const feb = pts.find((p) => p.date === '2026-02-01');
    const mar = pts.find((p) => p.date === '2026-03-01');
    const today = pts.find((p) => p.date === '2026-03-15');

    assert.equal(feb?.value, 30000);
    assert.equal(feb?.invested, 25000);
    assert.equal(feb?.profit, 5000);

    assert.equal(mar?.value, 35000);
    assert.equal(today?.value, 38000);
    assert.equal(today?.invested, 25000);
  });

  it('skips pre-ownership zero snapshot dates for bank_cash segment', () => {
    const pts = buildSegmentNetWorthPoints(snapshots, [bankAsset], {
      segmentTypes: [AssetType.SavingsAccount, AssetType.Cash],
      todayStr: '2026-03-15',
    });

    assert.equal(pts.find((p) => p.date === '2026-02-01'), undefined);
    assert.equal(pts.find((p) => p.date === '2026-03-01')?.value, 10000);
    assert.equal(pts.find((p) => p.date === '2026-03-15')?.value, 12000);
  });

  it('includes all asset types including bank_cash when includeAllTypes is true', () => {
    const pts = buildSegmentNetWorthPoints(
      snapshots,
      [stockAsset, mfAsset, bondAsset, bankAsset],
      {
        includeAllTypes: true,
        todayStr: '2026-03-15',
      }
    );

    assert.equal(pts.find((p) => p.date === '2026-02-01')?.value, 100000);
    assert.equal(pts.find((p) => p.date === '2026-03-01')?.value, 120000);
    assert.equal(pts.find((p) => p.date === '2026-03-15')?.value, 130000);
  });

  it('returns empty points when a segment has no assets', () => {
    const pts = buildSegmentNetWorthPoints(snapshots, [], {
      segmentTypes: [AssetType.Bond],
      todayStr: '2026-03-15',
    });

    assert.deepEqual(pts, []);
  });
});

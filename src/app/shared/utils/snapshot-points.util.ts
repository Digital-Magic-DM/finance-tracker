import type { Asset, AssetType, NetWorthPoint, PortfolioSnapshot } from '../../models/finance.models';

export interface SnapshotPointsOptions {
  /** When true, aggregates across all asset types (Overall / All Holdings). */
  includeAllTypes?: boolean;
  /** Asset types included in the segment when includeAllTypes is false. */
  segmentTypes?: readonly AssetType[];
  /** Returns the FX multiplier (e.g. USD -> INR) for an asset. */
  getFxRate?: (asset: Asset) => number;
  /** Override for today's YYYY-MM-DD date (primarily for deterministic testing). */
  todayStr?: string;
}

const BUY_PRICE_FALLBACK_TYPES = new Set<string>([
  'Cash',
  'SavingsAccount',
  'RealEstate',
  'Bond',
  'FixedDeposit',
]);

function resolveAssetPrice(asset: Asset): number {
  if (asset.currentPrice > 0) return asset.currentPrice;
  if (BUY_PRICE_FALLBACK_TYPES.has(asset.type)) {
    return asset.buyPrice || 0;
  }
  return 0;
}

function toIsoDate(value: Date | string | undefined): string | null {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function computeInvestedAtDate(
  assets: readonly Asset[],
  dateStr: string,
  getFxRate: (asset: Asset) => number
): number {
  let sum = 0;
  for (const a of assets) {
    const fx = getFxRate(a);
    const pDate = toIsoDate(a.purchaseDate);
    if (!pDate || pDate <= dateStr) {
      sum += (Number(a.quantity) || 0) * (Number(a.buyPrice) || 0) * fx;
    }
  }
  return sum;
}

/**
 * Builds time-series NetWorthPoint[] scoped strictly to a specific asset segment
 * (e.g. Stocks, Mutual Funds, Bonds & FDs, Bank & Cash, or All Holdings),
 * using per-asset-type snapshot breakdowns and purchase-date cost basis.
 */
export function buildSegmentNetWorthPoints(
  snapshots: readonly PortfolioSnapshot[],
  segmentAssets: readonly Asset[],
  options: SnapshotPointsOptions = {}
): NetWorthPoint[] {
  const getFx = options.getFxRate ?? (() => 1);
  const includeAll = options.includeAllTypes === true;
  const typeSet = new Set<AssetType>(
    options.segmentTypes && options.segmentTypes.length > 0
      ? options.segmentTypes
      : segmentAssets.map((a) => a.type)
  );

  let currentCost = 0;
  let currentValue = 0;
  for (const a of segmentAssets) {
    const cp = resolveAssetPrice(a);
    const fx = getFx(a);
    currentValue += (Number(a.quantity) || 0) * cp * fx;
    currentCost += (Number(a.quantity) || 0) * (Number(a.buyPrice) || 0) * fx;
  }

  // If a specific segment currently has zero holdings, return no stale points.
  if (!includeAll && segmentAssets.length === 0) {
    return [];
  }

  const pointsMap = new Map<string, NetWorthPoint>();

  for (const s of snapshots) {
    if (!s.date || isNaN(new Date(s.date).getTime())) continue;

    const investedAtDate = computeInvestedAtDate(segmentAssets, s.date, getFx);
    let value: number | undefined;
    let invested: number | undefined;

    if (includeAll) {
      const breakdownEntries = s.breakdown ? Object.values(s.breakdown) : [];
      const breakdownSum = breakdownEntries.reduce<number>(
        (sum, v) => sum + (Number(v) || 0),
        0
      );
      value =
        breakdownSum > 0
          ? breakdownSum
          : Number.isFinite(s.totalAssets) && s.totalAssets > 0
            ? s.totalAssets
            : s.netWorth;

      if (value === undefined || isNaN(value)) continue;
      if (value <= 0 && investedAtDate <= 0) continue;

      invested =
        s.totalInvested !== undefined && s.totalInvested !== null
          ? s.totalInvested
          : investedAtDate > 0
            ? investedAtDate
            : value;
    } else {
      let segmentBreakdownVal = 0;
      let hasAnyBreakdown = false;
      if (s.breakdown) {
        for (const t of typeSet) {
          if (s.breakdown[t] !== undefined && s.breakdown[t] !== null) {
            hasAnyBreakdown = true;
            segmentBreakdownVal += Number(s.breakdown[t]) || 0;
          }
        }
      }

      if (segmentBreakdownVal > 0) {
        value = segmentBreakdownVal;
      } else if (!hasAnyBreakdown && investedAtDate > 0) {
        value = investedAtDate;
      } else if (segmentBreakdownVal <= 0 && investedAtDate <= 0) {
        // User had no holdings in this segment at this snapshot date.
        continue;
      } else {
        // Segment has purchase history at this date even if snapshot breakdown omitted it.
        value = investedAtDate;
      }

      invested = investedAtDate > 0 ? investedAtDate : value;
    }

    const roundedVal = Math.round(value);
    const roundedInv = Math.round(invested);
    pointsMap.set(s.date, {
      date: s.date,
      value: roundedVal,
      invested: roundedInv,
      profit: roundedVal - roundedInv,
    });
  }

  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const today = options.todayStr ?? localToday;

  if (segmentAssets.length > 0) {
    const roundedCurr = Math.round(currentValue);
    const roundedCost = Math.round(currentCost);
    pointsMap.set(today, {
      date: today,
      value: roundedCurr,
      invested: roundedCost,
      profit: roundedCurr - roundedCost,
    });
  }

  // Synthesize baseline points from segment purchase dates if snapshots are sparse
  if (segmentAssets.length > 0) {
    const sortedAssets = [...segmentAssets]
      .filter((a) => !!toIsoDate(a.purchaseDate))
      .sort(
        (a, b) =>
          new Date(a.purchaseDate).getTime() - new Date(b.purchaseDate).getTime()
      );

    if (sortedAssets.length > 0) {
      const earliestPurchaseDate = new Date(sortedAssets[0].purchaseDate);
      const earliestSnapshotDate =
        pointsMap.size > 0
          ? new Date(
              Math.min(
                ...Array.from(pointsMap.keys()).map((d) => new Date(d).getTime())
              )
            )
          : new Date();

      const daysDiff =
        (earliestSnapshotDate.getTime() - earliestPurchaseDate.getTime()) /
        (1000 * 3600 * 24);
      if (pointsMap.size <= 2 || daysDiff > 14) {
        let cumulativeCost = 0;
        const syntheticDates = new Set<string>();
        for (const a of sortedAssets) {
          const dateStr = toIsoDate(a.purchaseDate);
          if (!dateStr) continue;
          const fx = getFx(a);
          cumulativeCost += (Number(a.quantity) || 0) * (Number(a.buyPrice) || 0) * fx;

          const d = new Date(dateStr);
          if (
            d.getTime() < earliestSnapshotDate.getTime() &&
            (!pointsMap.has(dateStr) || syntheticDates.has(dateStr))
          ) {
            const rounded = Math.round(cumulativeCost);
            syntheticDates.add(dateStr);
            pointsMap.set(dateStr, {
              date: dateStr,
              value: rounded,
              invested: rounded,
              profit: 0,
            });
          }
        }
      }
    }
  }

  return Array.from(pointsMap.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );
}

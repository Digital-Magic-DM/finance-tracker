import type { Asset } from '../../models/finance.models';

const NON_MARKET_TYPES = new Set<string>([
  'Cash',
  'SavingsAccount',
  'RealEstate',
  'Bond',
  'FixedDeposit',
]);

const LIQUID_BALANCE_TYPES = new Set<string>([
  'Cash',
  'SavingsAccount',
]);

export interface PortfolioSummaryTotals {
  currentValue: number;
  investedValue: number;
  totalGain: number;
  totalGainPct: number;
  dayGain: number;
  dayGainPct: number;
}

/** Whether an asset is a fixed-income, cash, or real-asset holding without daily market ticks. */
export function isNonMarketAssetType(asset: Pick<Asset, 'type'>): boolean {
  return NON_MARKET_TYPES.has(asset.type);
}

/**
 * Effective unit price in the asset's native currency.
 * Falls back to buyPrice when live currentPrice is unavailable (<= 0) so
 * unpriced holdings report 0 unrealized gain instead of -100%.
 */
export function getEffectiveAssetPrice(asset: Pick<Asset, 'currentPrice' | 'buyPrice'>): number {
  const cp = Number(asset.currentPrice) || 0;
  if (cp > 0) return cp;
  return Number(asset.buyPrice) || 0;
}

/** Native-currency current value (quantity * effective unit price). */
export function getAssetNativeValue(asset: Pick<Asset, 'currentPrice' | 'buyPrice' | 'quantity'>): number {
  const qty = Number(asset.quantity) || 0;
  return qty * getEffectiveAssetPrice(asset);
}

/**
 * Native-currency cost basis.
 * For SavingsAccount and Cash, cost matches current balance so bank/cash balances
 * do not generate artificial unrealized gains or losses.
 */
export function getAssetNativeCost(
  asset: Pick<Asset, 'type' | 'currentPrice' | 'buyPrice' | 'quantity'>,
): number {
  if (LIQUID_BALANCE_TYPES.has(asset.type)) {
    return getAssetNativeValue(asset);
  }
  const qty = Number(asset.quantity) || 0;
  const buy = Number(asset.buyPrice) || 0;
  return buy * qty;
}

/** INR current value with FX conversion applied. */
export function getAssetInrValue(
  asset: Pick<Asset, 'currentPrice' | 'buyPrice' | 'quantity'>,
  fxRate = 1,
): number {
  return getAssetNativeValue(asset) * (Number(fxRate) || 1);
}

/** INR cost basis with FX conversion applied. */
export function getAssetInrCost(
  asset: Pick<Asset, 'type' | 'currentPrice' | 'buyPrice' | 'quantity'>,
  fxRate = 1,
): number {
  return getAssetNativeCost(asset) * (Number(fxRate) || 1);
}

/** Whether an asset contributes to 1D market gain calculations. */
export function hasAssetDayChange(asset: Pick<Asset, 'type' | 'currentPrice' | 'dailyChange'>): boolean {
  if (isNonMarketAssetType(asset)) return false;
  return (Number(asset.currentPrice) || 0) > 0 && asset.dailyChange !== undefined && asset.dailyChange !== null;
}

/** Native-currency 1D gain/loss based on currentPrice and dailyChange %. */
export function getAssetNativeDayGain(
  asset: Pick<Asset, 'type' | 'currentPrice' | 'dailyChange' | 'quantity'>,
): number {
  if (!hasAssetDayChange(asset)) return 0;
  const cp = Number(asset.currentPrice) || 0;
  const qty = Number(asset.quantity) || 0;
  const pct = (Number(asset.dailyChange) || 0) / 100;
  return cp * pct * qty;
}

/** INR 1D gain/loss with FX conversion applied. */
export function getAssetInrDayGain(
  asset: Pick<Asset, 'type' | 'currentPrice' | 'dailyChange' | 'quantity'>,
  fxRate = 1,
): number {
  return getAssetNativeDayGain(asset) * (Number(fxRate) || 1);
}

/** Computes aggregate INR portfolio summary metrics across any list of holdings. */
export function computePortfolioSummary(
  assets: readonly Asset[],
  getFxRate: (asset: Asset) => number = () => 1,
): PortfolioSummaryTotals {
  let currentValue = 0;
  let investedValue = 0;
  let dayGain = 0;

  for (const asset of assets) {
    const fx = getFxRate(asset);
    currentValue += getAssetInrValue(asset, fx);
    investedValue += getAssetInrCost(asset, fx);
    dayGain += getAssetInrDayGain(asset, fx);
  }

  const totalGain = currentValue - investedValue;
  const totalGainPct = investedValue > 0 ? (totalGain / investedValue) * 100 : 0;
  const dayGainPct = currentValue > 0 ? (dayGain / currentValue) * 100 : 0;

  return {
    currentValue,
    investedValue,
    totalGain,
    totalGainPct,
    dayGain,
    dayGainPct,
  };
}

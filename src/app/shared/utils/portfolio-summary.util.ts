import type { Asset, Transaction } from '../../models/finance.models';

export const DEFAULT_USD_TO_INR_FALLBACK = 85.0;

function parseSafeTxDate(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw;
  if (typeof raw === 'object' && raw !== null && 'seconds' in raw) {
    const secs = (raw as { seconds?: unknown }).seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      const d = new Date(secs * 1000);
      return isNaN(d.getTime()) ? null : d;
    }
  }
  const d = new Date(raw as string | number);
  return isNaN(d.getTime()) ? null : d;
}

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

/** Whether an asset counts toward emergency liquid reserves across Dashboard, Essentials, Analytics & MCP. */
export function isLiquidEmergencyAsset(
  asset: Pick<Asset, 'type' | 'name' | 'isLiquid'>,
): boolean {
  if (
    asset.type === 'Cash' ||
    asset.type === 'SavingsAccount' ||
    asset.type === 'FixedDeposit' ||
    asset.isLiquid === true
  ) {
    return true;
  }
  if (asset.type === 'MutualFund') {
    return /liquid|overnight|arbitrage|money market|savings fund|cash/i.test(asset.name || '');
  }
  return false;
}

/** Total INR value of emergency liquid assets with FX applied. */
export function computeLiquidAssetsInr(
  assets: readonly Asset[],
  getFxRate: (asset: Asset) => number = () => 1,
): number {
  let total = 0;
  for (const a of assets) {
    if (!isLiquidEmergencyAsset(a)) continue;
    total += getAssetInrValue(a, getFxRate(a));
  }
  return total;
}

/**
 * Average monthly living burn from true living Expenses only (excludes Buy investments).
 * Returns 0 when no valid Expense transactions exist.
 */
export function computeMonthlyLivingExpense(transactions: readonly Transaction[]): number {
  let total = 0;
  const distinctMonths = new Set<string>();

  for (const tx of transactions) {
    if (tx.type !== 'Expense') continue;
    const amt = Number(tx.amount) || 0;
    if (amt <= 0) continue;
    const d = parseSafeTxDate(tx.date);
    if (!d) continue;
    total += amt;
    distinctMonths.add(`${d.getFullYear()}-${d.getMonth() + 1}`);
  }

  if (distinctMonths.size === 0 || total <= 0) return 0;
  return Math.round(total / distinctMonths.size);
}

/** Unified Emergency Buffer runway in months (0 when expense is 0/unconfigured). */
export function computeEmergencyRunwayMonths(
  liquidAssetsInr: number,
  monthlyExpenseInr: number,
): number {
  if (!Number.isFinite(liquidAssetsInr) || !Number.isFinite(monthlyExpenseInr)) return 0;
  if (liquidAssetsInr <= 0 || monthlyExpenseInr <= 0) return 0;
  return Math.round((liquidAssetsInr / monthlyExpenseInr) * 10) / 10;
}

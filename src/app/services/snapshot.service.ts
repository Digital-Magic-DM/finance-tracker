import { Injectable, inject, Injector, runInInjectionContext } from '@angular/core';
import {
    Firestore,
    collectionData,
    query,
    orderBy,
} from '@angular/fire/firestore';
import { doc, setDoc, collection } from 'firebase/firestore';
import { Auth, user } from '@angular/fire/auth';
import { toObservable } from '@angular/core/rxjs-interop';
import { combineLatest, Observable, of, switchMap } from 'rxjs';
import { PinSecurityService } from './pin-security.service';
import { PortfolioSnapshot, Asset, AssetType, NetWorthPoint } from '../models/finance.models';
import { PriceService } from './price.service';
import { GoogleFinanceService } from './google-finance.service';
import { EmiService } from './emi.service';
import { buildSegmentNetWorthPoints } from '../shared/utils/snapshot-points.util';
import { getAssetInrCost, getAssetInrValue } from '../shared/utils/portfolio-summary.util';
import { parseDateSafe, toLocalDateKey } from '../shared/utils/date.util';

@Injectable({ providedIn: 'root' })
export class SnapshotService {
    private firestore = inject(Firestore);
    private auth = inject(Auth);
    private injector = inject(Injector);
    private priceService = inject(PriceService);
    private googleFinance = inject(GoogleFinanceService);
    private emiService = inject(EmiService);
    private pinSecurity = inject(PinSecurityService, { optional: true });
    private locked$ = this.pinSecurity ? toObservable(this.pinSecurity.isLocked) : of(false);

    async saveSnapshot(assets: Asset[]): Promise<void> {
        const uid = this.auth.currentUser?.uid;
        if (!uid || assets.length === 0) return;

        const today = toLocalDateKey();
        const breakdown: any = {};
        let totalAssets = 0;
        let totalInvested = 0;

        for (const asset of assets) {
            const fx = this.priceService.isUSAsset(asset) ? this.googleFinance.usdToInrRate() : 1;
            const value = getAssetInrValue(asset, fx);
            const cost = getAssetInrCost(asset, fx);
            breakdown[asset.type] = (breakdown[asset.type] || 0) + value;
            totalAssets += value;
            totalInvested += cost;
        }

        const totalLiabilities = this.emiService.summaryMetrics().totalOutstandingBalance || 0;
        const snapshot: PortfolioSnapshot = {
            date: today,
            netWorth: Math.max(0, totalAssets - totalLiabilities),
            totalAssets,
            totalLiabilities,
            totalInvested,
            totalProfit: totalAssets - totalInvested,
            breakdown,
        };

        const ref = doc(this.firestore, `users/${uid}/snapshots/${today}`);
        await setDoc(ref, snapshot, { merge: true });
    }

    getSnapshots(): Observable<PortfolioSnapshot[]> {
        return combineLatest([user(this.auth), this.locked$]).pipe(
            switchMap(([currentUser, locked]) => {
                if (!currentUser || locked) return of([]);
                return new Observable<PortfolioSnapshot[]>((subscriber) =>
                    runInInjectionContext(this.injector, () => {
                        const col = collection(this.firestore, `users/${currentUser.uid}/snapshots`);
                        const q = query(col, orderBy('date', 'asc'));
                        const sub = (collectionData(q, { idField: 'id' }) as Observable<PortfolioSnapshot[]>).subscribe(subscriber);
                        return () => sub.unsubscribe();
                    })
                );
            })
        );
    }

    buildNetWorthPoints(snapshots: PortfolioSnapshot[], assets: Asset[] = []): NetWorthPoint[] {
        let currentCost = 0;
        let currentAssets = 0;
        for (const a of assets) {
            const fx = this.priceService.isUSAsset(a) ? this.googleFinance.usdToInrRate() : 1;
            currentAssets += getAssetInrValue(a, fx);
            currentCost += getAssetInrCost(a, fx);
        }
        const totalLiabilities = this.emiService.summaryMetrics().totalOutstandingBalance || 0;
        const currentNetWorth = Math.max(0, currentAssets - totalLiabilities);

        const pointsMap = new Map<string, NetWorthPoint>();

        // 1. Process all snapshots
        for (const s of snapshots) {
            if (!s.date || isNaN(s.netWorth)) continue;

            const invested = s.totalInvested !== undefined && s.totalInvested !== null
                ? s.totalInvested
                : (Number.isFinite(s.totalAssets) ? s.totalAssets! : s.netWorth);

            const profit = s.totalProfit !== undefined && s.totalProfit !== null
                ? s.totalProfit
                : ((Number.isFinite(s.totalAssets) ? s.totalAssets! : s.netWorth) - invested);

            pointsMap.set(s.date, {
                date: s.date,
                value: Math.round(s.netWorth),
                invested: Math.round(invested),
                profit: Math.round(profit)
            });
        }

        const today = toLocalDateKey();

        // Ensure today's live Net Worth point (Assets - Liabilities) matches Dashboard headline
        if (assets.length > 0) {
            pointsMap.set(today, {
                date: today,
                value: Math.round(currentNetWorth),
                invested: Math.round(currentCost),
                profit: Math.round(currentAssets - currentCost)
            });
        }

        // 2. Synthesize baseline points from asset purchase dates if snapshots are sparse (<= 2)
        if (assets.length > 0) {
            const sortedAssets = [...assets]
                .filter(a => !!parseDateSafe(a.purchaseDate))
                .sort((a, b) => (parseDateSafe(a.purchaseDate)?.getTime() || 0) - (parseDateSafe(b.purchaseDate)?.getTime() || 0));

            if (sortedAssets.length > 0) {
                const earliestPurchaseDate = parseDateSafe(sortedAssets[0].purchaseDate)!;
                const earliestSnapshotDate = pointsMap.size > 0
                    ? new Date(Math.min(...Array.from(pointsMap.keys()).map(d => parseDateSafe(d)?.getTime() || Date.now())))
                    : new Date();

                const daysDiff = (earliestSnapshotDate.getTime() - earliestPurchaseDate.getTime()) / (1000 * 3600 * 24);
                if (pointsMap.size <= 2 || daysDiff > 14) {
                    let cumulativeCost = 0;
                    const syntheticDates = new Set<string>();
                    for (const a of sortedAssets) {
                        const d = parseDateSafe(a.purchaseDate);
                        if (!d) continue;
                        const dateStr = toLocalDateKey(d);
                        if (!dateStr) continue;

                        const fx = this.priceService.isUSAsset(a) ? this.googleFinance.usdToInrRate() : 1;
                        cumulativeCost += getAssetInrCost(a, fx);

                        if (d.getTime() < earliestSnapshotDate.getTime() && (!pointsMap.has(dateStr) || syntheticDates.has(dateStr))) {
                            syntheticDates.add(dateStr);
                            pointsMap.set(dateStr, {
                                date: dateStr,
                                value: Math.round(cumulativeCost),
                                invested: Math.round(cumulativeCost),
                                profit: 0
                            });
                        }
                    }
                }
            }
        }

        return Array.from(pointsMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    }

    /**
     * Builds historical NetWorthPoint[] scoped to a single portfolio segment
     * (e.g. Stocks, Mutual Funds, Bonds & FDs, Bank & Cash, or All Holdings).
     */
    buildSegmentPoints(
        snapshots: PortfolioSnapshot[],
        segmentAssets: Asset[],
        segmentTypes: readonly AssetType[],
        includeAllTypes = false
    ): NetWorthPoint[] {
        return buildSegmentNetWorthPoints(snapshots, segmentAssets, {
            segmentTypes,
            includeAllTypes,
            getFxRate: (a) => (this.priceService.isUSAsset(a) ? this.googleFinance.usdToInrRate() : 1),
        });
    }
}

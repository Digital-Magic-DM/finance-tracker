import { Injectable, Injector, inject, computed, runInInjectionContext } from '@angular/core';
import { Firestore, doc, docData, setDoc } from '@angular/fire/firestore';
import { Auth, user } from '@angular/fire/auth';
import { Observable, combineLatest, of, switchMap } from 'rxjs';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { PinSecurityService } from './pin-security.service';
import { AssetService } from './asset.service';
import { TransactionService } from './transaction.service';
import { GoogleFinanceService } from './google-finance.service';
import { PriceService } from './price.service';
import { SnapshotService } from './snapshot.service';
import { TransactionType, EssentialsProfile } from '../models/finance.models';
import {
    computeEmergencyRunwayMonths,
    computeLiquidAssetsInr,
    computeMonthlyLivingExpense,
    getAssetInrValue,
} from '../shared/utils/portfolio-summary.util';
import { parseDateSafe } from '../shared/utils/date.util';

@Injectable({ providedIn: 'root' })
export class EssentialsService {
    private firestore = inject(Firestore);
    private auth = inject(Auth);
    private injector = inject(Injector);
    private pinSecurity = inject(PinSecurityService, { optional: true });
    private assetService = inject(AssetService);
    private txService = inject(TransactionService);
    private googleFinance = inject(GoogleFinanceService);
    private priceService = inject(PriceService);
    private snapshotService = inject(SnapshotService);
    private locked$ = this.pinSecurity ? toObservable(this.pinSecurity.isLocked) : of(false);

    // Profile Data (reactive across PIN unlock and account switch)
    private profileRef$ = combineLatest([user(this.auth), this.locked$]).pipe(
        switchMap(([currentUser, locked]) => {
            if (!currentUser || locked) return of(null);
            return new Observable<EssentialsProfile | null>((subscriber) =>
                runInInjectionContext(this.injector, () => {
                    const ref = doc(this.firestore, `users/${currentUser.uid}/essentials/profile`);
                    return docData(ref).subscribe(subscriber as any);
                })
            );
        })
    );

    profile = toSignal(this.profileRef$, { initialValue: null });

    // Base Signals
    assets = toSignal(this.assetService.getAssets(), { initialValue: [] });
    transactions = toSignal(this.txService.getTransactions(), { initialValue: [] });
    snapshots = toSignal(this.snapshotService.getSnapshots(), { initialValue: [] });

    // Unified Emergency Runway & Expense computations (0 when unconfigured/empty rather than fake constants)
    avgMonthlyExpense = computed(() => computeMonthlyLivingExpense(this.transactions()));

    effectiveMonthlyExpense = computed(() => {
        const profile = this.profile();
        if (profile?.monthlyExpenseOverride && profile.monthlyExpenseOverride > 0) {
            return profile.monthlyExpenseOverride;
        }
        return this.avgMonthlyExpense();
    });

    isExpenseEstimated = computed(() => {
        const profile = this.profile();
        if (profile?.monthlyExpenseOverride && profile.monthlyExpenseOverride > 0) return false;
        return this.avgMonthlyExpense() === 0;
    });

    // 2. Effective Monthly Income (Profile override -> Transaction Income average -> 0)
    effectiveMonthlyIncome = computed(() => {
        const profile = this.profile();
        if (profile?.monthlyIncomeOverride && profile.monthlyIncomeOverride > 0) {
            return profile.monthlyIncomeOverride;
        }
        const incomeTxs = this.transactions().filter(t => t.type === TransactionType.Income);
        if (incomeTxs.length > 0) {
            const monthsObserved = new Set<string>();
            let sum = 0;
            for (const t of incomeTxs) {
                const d = parseDateSafe(t.date);
                if (!d) continue;
                monthsObserved.add(`${d.getFullYear()}-${d.getMonth() + 1}`);
                sum += Number(t.amount) || 0;
            }
            if (monthsObserved.size > 0 && sum > 0) {
                return Math.round(sum / monthsObserved.size);
            }
        }
        return 0;
    });

    // 3. Savings Rate (%)
    savingsRate = computed(() => {
        const inc = this.effectiveMonthlyIncome();
        const exp = this.effectiveMonthlyExpense();
        if (inc <= 0) return 0;
        return Math.max(0, Math.min(100, Math.round(((inc - exp) / inc) * 100)));
    });

    // 4. Liquid Assets Total (Cash + Savings + FDs + Liquid/Overnight/Arbitrage MFs + isLiquid in INR)
    liquidAssetsTotal = computed(() =>
        computeLiquidAssetsInr(
            this.assets(),
            (a) => (this.priceService.isUSAsset(a) ? this.googleFinance.usdToInrRate() : 1)
        )
    );

    // 5. Emergency Runway (Months)
    runwayMonths = computed(() =>
        computeEmergencyRunwayMonths(this.liquidAssetsTotal(), this.effectiveMonthlyExpense())
    );

    // 5.1 Configured Target Runway (Defaults to 6 months if not specified)
    targetRunwayMonths = computed(() => {
        const profile = this.profile();
        return profile?.targetRunwayMonths && profile.targetRunwayMonths > 0 ? profile.targetRunwayMonths : 6;
    });

    targetRunwayCapital = computed(() => {
        return this.effectiveMonthlyExpense() * this.targetRunwayMonths();
    });

    runwayTargetProgress = computed(() => {
        const target = this.targetRunwayCapital();
        if (target <= 0) return 0;
        return Math.min(100, Math.round((this.liquidAssetsTotal() / target) * 100));
    });

    runwayDeficitOrSurplus = computed(() => {
        return this.liquidAssetsTotal() - this.targetRunwayCapital();
    });

    // 5.2 Runway Tier Benchmarks (3m, 6m, 12m)
    runwayTargets = computed(() => {
        const expense = this.effectiveMonthlyExpense();
        return {
            risky: expense * 3,
            safe: expense * 6,
            ideal: expense * 12
        };
    });

    // 5.3 Current Net Worth
    currentNetWorth = computed(() => {
        return this.assets().reduce(
            (s, a) => s + getAssetInrValue(a, this.priceService.isUSAsset(a) ? this.googleFinance.usdToInrRate() : 1),
            0
        );
    });

    // 6. FI Target Net Worth (Multiplier x Annual Expense)
    fiTargetNetWorth = computed(() => {
        const profile = this.profile();
        const multiplier = profile?.annualExpenseMultiplier || 25;
        return (this.effectiveMonthlyExpense() * 12) * multiplier;
    });

    // 6.1 FI Progress (%)
    fiProgressPct = computed(() => {
        const target = this.fiTargetNetWorth();
        if (target <= 0) return 0;
        return Math.min(100, Math.max(0, Math.round((this.currentNetWorth() / target) * 1000) / 10));
    });

    // 6.2 FI Clock (Years to Financial Independence)
    yearsToFI = computed(() => {
        const currentNetWorth = this.currentNetWorth();
        const targetNetWorth = this.fiTargetNetWorth();
        const gap = targetNetWorth - currentNetWorth;
        if (gap <= 0) return 0; // Already FI!

        const annualSavings = (this.effectiveMonthlyIncome() - this.effectiveMonthlyExpense()) * 12;
        if (annualSavings <= 0) return Infinity;

        const raw = gap / annualSavings;
        return Math.round(raw * 10) / 10;
    });

    // 7. Insurance Logic
    idealTermCover = computed(() => {
        const annualExpense = this.effectiveMonthlyExpense() * 12;
        const target = annualExpense * 25;
        return Math.max(target - this.currentNetWorth(), 0);
    });

    idealHealthCover = computed(() => {
        const profile = this.profile();
        const deps = profile?.dependents || 0;
        // Solo: 10L Ideal, Family with dependents: 25L Ideal
        return deps > 0 ? 2500000 : 1000000;
    });

    // 8. Health Score (1-10)
    healthScore = computed(() => {
        let score = 0;

        // Savings Rate (35%) - 40%+ yields full 3.5 points
        const sr = this.savingsRate();
        score += (Math.min(sr / 40, 1) * 3.5);

        // Runway (35%) - 12 months buffer yields full 3.5 points
        const rw = this.runwayMonths();
        score += (Math.min(rw / 12, 1) * 3.5);

        // Insurance (30%) - 1.5 Term + 1.5 Health
        const profile = this.profile();
        const term = profile?.insurance?.termCover || 0;
        const health = profile?.insurance?.healthCover || 0;
        const targetTerm = this.idealTermCover();
        const targetHealth = this.idealHealthCover();

        if (targetTerm === 0) {
            score += 1.5; // FI reached
        } else {
            score += Math.min(term / targetTerm, 1) * 1.5;
        }

        score += Math.min(health / targetHealth, 1) * 1.5;

        return Math.round(Math.min(10, Math.max(0, score)) * 10) / 10;
    });

    // Helper: Estimated Monthly Income and Savings
    estimatedMonthlyIncome = computed(() => this.effectiveMonthlyIncome());

    estimatedMonthlySavings = computed(() => {
        return Math.max(0, this.effectiveMonthlyIncome() - this.effectiveMonthlyExpense());
    });

    // 9. Financial & Essentials Progress Leap (Tracking How Far User Has Jumped)
    progressLeap = computed(() => {
        const profile = this.profile();
        const currentNW = this.currentNetWorth();
        const currentRunway = this.runwayMonths();
        const currentHealth = this.healthScore();
        const currentFiPct = this.fiProgressPct();
        const currentFiYears = this.yearsToFI();
        const currentSavingsRate = this.savingsRate();
        const snapList = this.snapshots();

        // 1. Determine baseline starting date
        let startDateStr = profile?.startingDate;
        if (!startDateStr) {
            if (snapList.length > 0 && snapList[0].date) {
                startDateStr = snapList[0].date;
            } else {
                // Find earliest asset purchase date
                const assetsWithDates = this.assets()
                    .filter(a => a.purchaseDate && !isNaN(new Date(a.purchaseDate).getTime()))
                    .sort((a, b) => new Date(a.purchaseDate).getTime() - new Date(b.purchaseDate).getTime());
                if (assetsWithDates.length > 0) {
                    startDateStr = new Date(assetsWithDates[0].purchaseDate).toISOString().split('T')[0];
                } else {
                    const d = new Date();
                    d.setMonth(d.getMonth() - 6);
                    startDateStr = d.toISOString().split('T')[0];
                }
            }
        }

        // 2. Determine baseline starting net worth
        let startNW = profile?.startingNetWorth;
        if (startNW === undefined || startNW === null || startNW <= 0) {
            if (snapList.length > 0 && snapList[0].netWorth > 0) {
                startNW = snapList[0].netWorth;
            } else {
                // Cost basis of all assets
                const totalCost = this.assets().reduce((s, a) => {
                    const fx = this.priceService.isUSAsset(a) ? this.googleFinance.usdToInrRate() : 1;
                    return s + (a.quantity * a.buyPrice * fx);
                }, 0);
                startNW = totalCost > 0 ? totalCost : Math.round(currentNW * 0.7);
            }
        }

        // 3. Determine baseline starting runway
        let startRunway = profile?.startingRunwayMonths;
        if (startRunway === undefined || startRunway === null) {
            startRunway = Math.max(0.5, Math.round(Math.min(currentRunway * 0.4, 2) * 10) / 10);
        }

        // 4. Determine baseline health score
        const startHealth = 4.5;

        // 5. Calculate Jump Deltas
        const nwJump = currentNW - startNW;
        const nwGrowthPct = startNW > 0 ? Math.round((nwJump / startNW) * 1000) / 10 : 0;
        const runwayJump = Math.round((currentRunway - startRunway) * 10) / 10;
        const healthJump = Math.round((currentHealth - startHealth) * 10) / 10;

        // Months elapsed
        const startD = new Date(startDateStr);
        const nowD = new Date();
        const monthsElapsed = Math.max(
            1,
            (nowD.getFullYear() - startD.getFullYear()) * 12 + (nowD.getMonth() - startD.getMonth())
        );

        // Milestone Stages Progress
        const stage1Completed = currentRunway >= 3;
        const stage2Completed = currentRunway >= 6 && (profile?.insurance?.termCover || 0) > 0;
        const stage3Completed = currentSavingsRate >= 30 && currentNW >= 1000000;
        const stage4Completed = currentNW >= this.fiTargetNetWorth() && this.fiTargetNetWorth() > 0;

        let currentStageNumber = 1;
        if (stage4Completed) currentStageNumber = 4;
        else if (stage3Completed) currentStageNumber = 4;
        else if (stage2Completed) currentStageNumber = 3;
        else if (stage1Completed) currentStageNumber = 2;

        return {
            startDate: startDateStr,
            monthsElapsed,
            startNW,
            currentNW,
            nwJump,
            nwGrowthPct,
            startRunway,
            currentRunway,
            runwayJump,
            startHealth,
            currentHealth,
            healthJump,
            currentFiPct,
            currentFiYears,
            currentSavingsRate,
            currentStageNumber,
            stages: [
                {
                    id: 1,
                    title: 'Survival Buffer',
                    desc: '3 Months liquid runway to weather unforeseen job or life shocks',
                    target: '3M Runway',
                    isCompleted: stage1Completed,
                    isCurrent: currentStageNumber === 1,
                    icon: 'shield'
                },
                {
                    id: 2,
                    title: 'Fortress Protection',
                    desc: '6+ Months runway & pure term life insurance to protect family',
                    target: '6M + Insurance',
                    isCompleted: stage2Completed,
                    isCurrent: currentStageNumber === 2,
                    icon: 'verified_user'
                },
                {
                    id: 3,
                    title: 'Wealth Velocity',
                    desc: '30%+ Monthly savings rate & rapid capital compounding (> ₹10L NW)',
                    target: '30%+ Savings & 10L+',
                    isCompleted: stage3Completed,
                    isCurrent: currentStageNumber === 3,
                    icon: 'trending_up'
                },
                {
                    id: 4,
                    title: 'Financial Independence (FI)',
                    desc: '25x Annual burn reached. Work becomes 100% optional forever',
                    target: '25x Annual Burn',
                    isCompleted: stage4Completed,
                    isCurrent: currentStageNumber === 4,
                    icon: 'flight_takeoff'
                }
            ]
        };
    });

    async updateProfile(data: Partial<EssentialsProfile>) {
        const uid = this.auth.currentUser?.uid;
        if (!uid) return;
        const ref = doc(this.firestore, `users/${uid}/essentials/profile`);
        await setDoc(ref, data, { merge: true });
    }
}

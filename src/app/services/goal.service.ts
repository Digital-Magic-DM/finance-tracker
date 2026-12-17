import { Injectable, inject, signal, computed, effect } from '@angular/core';
import { Firestore } from '@angular/fire/firestore';
import { Auth, user } from '@angular/fire/auth';
import { toSignal } from '@angular/core/rxjs-interop';
import { collection, doc, setDoc, deleteDoc, getDocs, deleteField } from 'firebase/firestore';
import { AssetService } from './asset.service';
import { SipService } from './sip.service';
import { PinSecurityService } from './pin-security.service';
import { SnackbarService } from './snackbar.service';
import { GoogleFinanceService } from './google-finance.service';
import { PriceService } from './price.service';
import { getAssetInrValue } from '../shared/utils/portfolio-summary.util';
import { parseDateSafe, toLocalDateKey } from '../shared/utils/date.util';
import {
  Goal,
  GoalSummaryMetrics,
  GoalWithProgress,
  GOAL_CATEGORY_CONFIG,
} from '../models/goal.models';
import { Asset } from '../models/finance.models';
import { Sip } from '../models/sip.models';

const STORAGE_KEY = 'fintracker_goals_v1';

@Injectable({
  providedIn: 'root',
})
export class GoalService {
  private firestore = inject(Firestore, { optional: true });
  private auth = inject(Auth, { optional: true });
  private assetService = inject(AssetService);
  private sipService = inject(SipService);
  private pinSecurity = inject(PinSecurityService, { optional: true });
  private snackbar = inject(SnackbarService);
  private googleFinance = inject(GoogleFinanceService);
  private priceService = inject(PriceService);
  private currentUser = this.auth ? toSignal(user(this.auth)) : signal(null);

  readonly goals = signal<Goal[]>([]);
  readonly loading = signal<boolean>(false);

  // Live assets signal
  readonly assets = signal<Asset[]>([]);

  constructor() {
    this.assetService.getAssets().subscribe((list) => this.assets.set(list || []));
    effect(() => {
      const currentUser = this.currentUser();
      const locked = this.pinSecurity?.isLocked();
      if (currentUser && !locked) {
        this.loadGoals();
      } else {
        this.goals.set([]);
      }
    });
  }

  // ── Computed Goals With Live Progress ──
  readonly goalsWithProgress = computed<GoalWithProgress[]>(() => {
    const goalsList = this.goals();
    const assetsList = this.assets() || [];
    const sipsList = this.sipService.sips() || [];

    const today = new Date();

    return goalsList.map((g) => {
      // 1. Assets mapped to this goal
      const mappedAssets = assetsList.filter((a) => a.goalId === g.id);
      const usdRate = this.googleFinance.usdToInrRate();
      const mappedAssetsValue = mappedAssets.reduce((sum, a) => {
        const fx = this.priceService.isUSAsset(a) ? usdRate : 1;
        return sum + getAssetInrValue(a, fx);
      }, 0);

      // 2. SIPs mapped to this goal
      const mappedSips = sipsList.filter((s) => s.goalId === g.id);
      const mappedSipsInvested = mappedSips.reduce((sum, s) => sum + (s.totalInvested || 0), 0);
      const mappedSipsMonthly = mappedSips.reduce(
        (sum, s) => sum + (s.status === 'Active' ? s.amount : 0),
        0
      );

      // 3. Current Accumulated Capital
      const manualContr = g.manualContribution || 0;
      const currentAmount = Math.round(mappedAssetsValue + mappedSipsInvested + manualContr);

      // 4. Progress and remaining
      const target = g.targetAmount || 1;
      const progressPct = Math.min(100, Math.round((currentAmount / target) * 100));
      const remainingAmount = Math.max(0, target - currentAmount);

      // 5. Timeline & Required Monthly Savings
      const targetD = parseDateSafe(g.targetDate);
      const diffMonths = targetD
        ? (targetD.getFullYear() - today.getFullYear()) * 12 +
          (targetD.getMonth() - today.getMonth())
        : 1;
      const monthsRemaining = Math.max(1, diffMonths);

      const requiredMonthlySavings =
        remainingAmount > 0 ? Math.round(remainingAmount / monthsRemaining) : 0;

      // 6. Feasibility status
      const isAchieved = currentAmount >= g.targetAmount;
      const isOnTrack = isAchieved || mappedSipsMonthly >= requiredMonthlySavings * 0.9;
      const status: 'In Progress' | 'Achieved' | 'Needs Boost' = isAchieved
        ? 'Achieved'
        : isOnTrack
        ? 'In Progress'
        : 'Needs Boost';

      return {
        ...g,
        currentAmount,
        progressPct,
        remainingAmount,
        monthlySipAmount: mappedSipsMonthly,
        monthsRemaining,
        requiredMonthlySavings,
        isOnTrack,
        status,
        mappedAssetsCount: mappedAssets.length,
        mappedSipsCount: mappedSips.length,
        mappedAssetNames: mappedAssets.map((a) => a.name),
        mappedSipNames: mappedSips.map((s) => s.name),
      };
    });
  });

  // ── Overall Summary Metrics ──
  readonly summaryMetrics = computed<GoalSummaryMetrics>(() => {
    const list = this.goalsWithProgress();
    const totalGoals = list.length;
    const achievedGoals = list.filter((g) => g.status === 'Achieved').length;
    const activeGoals = totalGoals - achievedGoals;

    const totalTargetAmount = list.reduce((sum, g) => sum + g.targetAmount, 0);
    const totalAccumulatedAmount = list.reduce((sum, g) => sum + g.currentAmount, 0);
    const totalMonthlySipAllocated = list.reduce((sum, g) => sum + g.monthlySipAmount, 0);

    const overallProgressPct =
      totalTargetAmount > 0
        ? Math.min(100, Math.round((totalAccumulatedAmount / totalTargetAmount) * 100))
        : 0;

    return {
      totalGoals,
      activeGoals,
      achievedGoals,
      totalTargetAmount,
      totalAccumulatedAmount,
      overallProgressPct,
      totalMonthlySipAllocated,
    };
  });

  private getUidStorageKey(uid?: string | null): string | null {
    const resolved = uid ?? this.auth?.currentUser?.uid;
    return resolved ? `${STORAGE_KEY}_${resolved}` : null;
  }

  // ── Persistence & Loading ──
  async loadGoals() {
    const uid = this.auth?.currentUser?.uid;
    if (!uid || this.pinSecurity?.isLocked()) {
      this.goals.set([]);
      return;
    }

    this.loading.set(true);
    let loaded: Goal[] = [];
    const uidKey = this.getUidStorageKey(uid);

    if (this.firestore && uid) {
      try {
        const snap = await getDocs(collection(this.firestore, `users/${uid}/goals`));
        if (!snap.empty) {
          loaded = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Goal));
          this.goals.set(loaded);
          await this.saveGoals(loaded);
        } else {
          // Create starter goal only when Firestore confirms empty collection for this UID
          const starter = this.createStarterGoal();
          await this.addGoal(starter);
          return;
        }
      } catch (err) {
        console.warn('[GoalService] Firestore load error:', err);
        if (uidKey) {
          try {
            const cached = localStorage.getItem(uidKey);
            if (cached) {
              loaded = JSON.parse(cached);
              this.goals.set(loaded);
            }
          } catch {}
        }
      }
    }

    this.loading.set(false);
  }

  private createStarterGoal(): Goal {
    const today = new Date();
    const targetDate = toLocalDateKey(new Date(today.getFullYear() + 10, 11, 31));
    return {
      id: `goal_${Date.now()}_starter`,
      name: 'Financial Freedom & Wealth',
      category: 'Wealth',
      targetAmount: 5000000,
      targetDate,
      priority: 'High',
      notes: 'Build long-term compounding wealth and achieve financial independence.',
      color: GOAL_CATEGORY_CONFIG.Wealth.color,
      icon: GOAL_CATEGORY_CONFIG.Wealth.icon,
      createdAt: new Date().toISOString(),
    };
  }

  private async saveGoals(list: Goal[]) {
    this.goals.set(list);
    const uidKey = this.getUidStorageKey();
    if (!uidKey) return;
    try {
      localStorage.setItem(uidKey, JSON.stringify(list));
    } catch {}
  }

  // ── CRUD Operations ──
  async addGoal(goal: Omit<Goal, 'id' | 'createdAt'>): Promise<string> {
    const newId = `goal_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    const newGoal: Goal = {
      ...goal,
      id: newId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const nextList = [...this.goals(), newGoal];
    await this.saveGoals(nextList);

    const uid = this.auth?.currentUser?.uid;
    if (this.firestore && uid) {
      try {
        const ref = doc(this.firestore, `users/${uid}/goals/${newId}`);
        await setDoc(ref, newGoal);
      } catch (e) {
        console.warn('[GoalService] Firestore write error:', e);
      }
    }

    this.snackbar.show(`Goal "${newGoal.name}" created!`, 'success');
    return newId;
  }

  async updateGoal(id: string, updates: Partial<Goal>): Promise<void> {
    const list = this.goals();
    const idx = list.findIndex((g) => g.id === id);
    if (idx === -1) return;

    const updated: Goal = {
      ...list[idx],
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;

    await this.saveGoals([...list]);

    const uid = this.auth?.currentUser?.uid;
    if (this.firestore && uid) {
      try {
        const ref = doc(this.firestore, `users/${uid}/goals/${id}`);
        await setDoc(ref, updated, { merge: true });
      } catch (e) {
        console.warn('[GoalService] Firestore update error:', e);
      }
    }

    this.snackbar.show(`Goal "${updated.name}" updated.`, 'success');
  }

  async deleteGoal(id: string): Promise<void> {
    const list = this.goals().filter((g) => g.id !== id);
    await this.saveGoals(list);

    // Unmap any assets linked to this goal
    const assets = this.assets() || [];
    for (const a of assets) {
      if (a.goalId === id && a.id) {
        try {
          await this.assetService.updateAsset(a.id, {
            goalId: deleteField() as any,
            goalName: deleteField() as any,
          });
        } catch {}
      }
    }

    // Unmap any SIPs linked to this goal
    const sips = this.sipService.sips() || [];
    for (const s of sips) {
      if (s.goalId === id) {
        try {
          await this.sipService.updateSip(s.id, {
            goalId: deleteField() as any,
            goalName: deleteField() as any,
          });
        } catch {}
      }
    }

    const uid = this.auth?.currentUser?.uid;
    if (this.firestore && uid) {
      try {
        const ref = doc(this.firestore, `users/${uid}/goals/${id}`);
        await deleteDoc(ref);
      } catch (e) {
        console.warn('[GoalService] Firestore delete error:', e);
      }
    }

    this.snackbar.show('Goal deleted and investments unlinked.', 'info');
  }

  // ── Mapping Helpers ──
  async mapAssetToGoal(assetId: string, goalId: string | null): Promise<void> {
    const goal = goalId ? this.goals().find((g) => g.id === goalId) : null;
    await this.assetService.updateAsset(assetId, {
      goalId: (goalId || deleteField()) as any,
      goalName: (goal ? goal.name : deleteField()) as any,
    });
    this.snackbar.show(
      goalId ? `Asset mapped to goal: "${goal?.name}"` : 'Asset unlinked from goal.',
      'success'
    );
  }

  async mapSipToGoal(sipId: string, goalId: string | null): Promise<void> {
    const goal = goalId ? this.goals().find((g) => g.id === goalId) : null;
    await this.sipService.updateSip(sipId, {
      goalId: (goalId || deleteField()) as any,
      goalName: (goal ? goal.name : deleteField()) as any,
    });
    this.snackbar.show(
      goalId ? `SIP mapped to goal: "${goal?.name}"` : 'SIP unlinked from goal.',
      'success'
    );
  }

  async batchMapInvestments(
    _goalId: string,
    assetUpdates: { id: string; changes: Partial<Asset> }[],
    sipUpdates: { id: string; changes: Partial<Sip> }[]
  ): Promise<void> {
    const promises: Promise<any>[] = [];
    if (assetUpdates.length > 0) {
      promises.push(this.assetService.batchUpdateAssets(assetUpdates));
    }
    if (sipUpdates.length > 0) {
      promises.push(this.sipService.batchUpdateSips(sipUpdates));
    }
    await Promise.all(promises);
  }

  async addManualContribution(goalId: string, amount: number): Promise<void> {
    const goal = this.goals().find((g) => g.id === goalId);
    if (!goal || amount <= 0) return;

    const currentContr = goal.manualContribution || 0;
    await this.updateGoal(goalId, {
      manualContribution: currentContr + amount,
    });
    this.snackbar.show(`Added ₹${amount.toLocaleString()} to "${goal.name}"`, 'success');
  }
}

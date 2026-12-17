import { Component, inject, signal, computed, ChangeDetectionStrategy, HostListener } from '@angular/core';
import { CurrencyPipe, DecimalPipe, CommonModule } from '@angular/common';
import { EssentialsService } from '../../services/essentials.service';
import { FormsModule } from '@angular/forms';
import {
    PageControlBarComponent,
    HeroSummaryCardComponent,
    HeroMetricItem,
    HeroMetricTone,
} from '../../shared/ui';

@Component({
    selector: 'app-essentials',
    standalone: true,
    imports: [
        CommonModule,
        CurrencyPipe,
        DecimalPipe,
        FormsModule,
        PageControlBarComponent,
        HeroSummaryCardComponent,
    ],
    templateUrl: './essentials.component.html',
    styleUrl: './essentials.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EssentialsComponent {
    public essentialsService = inject(EssentialsService);
    Math = Math;
    
    // UI state for inline expansions
    showRunwayInfo = signal(false);
    showFireInfo = signal(false);
    showTermInfo = signal(false);
    showHealthInfo = signal(false);

    // Form Signals for editing profile
    isEditing = signal(false);
    isSaving = signal(false);
    editData = signal({
        age: 30,
        dependents: 0,
        targetRetirementAge: 60,
        annualExpenseMultiplier: 25,
        insurance: {
            termCover: 0,
            healthCover: 0
        },
        monthlyExpenseOverride: 0,
        monthlyIncomeOverride: 0,
        targetRunwayMonths: 6,
        startingNetWorth: 0,
        startingDate: '',
        startingRunwayMonths: 1
    });

    // FI Matrix Data (Savings Rate vs Years to FI)
    fiMatrix: { rate: number, years: number | string }[] = [
        { rate: 10, years: 51 },
        { rate: 20, years: 37 },
        { rate: 30, years: 28 },
        { rate: 40, years: 22 },
        { rate: 50, years: 17 },
        { rate: 60, years: 12.5 },
        { rate: 70, years: 8.5 },
        { rate: 80, years: 5.5 },
        { rate: 90, years: '< 3' },
    ];

    healthStatus = computed(() => {
        const score = this.essentialsService.healthScore();
        if (score >= 9) return { label: 'Optimal', color: '#00d09c', icon: 'auto_awesome', grade: 'A+' };
        if (score >= 7.5) return { label: 'Strong', color: '#3B82F6', icon: 'verified', grade: 'A' };
        if (score >= 5) return { label: 'Stable', color: '#d97706', icon: 'check_circle', grade: 'B' };
        return { label: 'Needs Focus', color: '#eb5b3c', icon: 'error', grade: 'C' };
    });

    healthHeroTone = computed<HeroMetricTone>(() => {
        const score = this.essentialsService.healthScore();
        if (score >= 9) return 'teal';
        if (score >= 7.5) return 'positive';
        if (score >= 5) return 'default';
        return 'negative';
    });

    healthMetrics = computed<HeroMetricItem[]>(() => {
        const rw = this.essentialsService.runwayMonths();
        const sr = this.essentialsService.savingsRate();
        const fiPct = this.essentialsService.fiProgressPct();
        const yrsFi = this.essentialsService.yearsToFI();
        const burn = this.essentialsService.effectiveMonthlyExpense();
        const est = this.essentialsService.isExpenseEstimated();

        return [
            {
                label: 'Emergency Buffer',
                value: `${rw.toFixed(1)} Mo`,
                subValue: rw >= 12 ? 'Bulletproof' : (rw >= 6 ? 'Comfortable' : (rw >= 3 ? 'Moderate' : 'Risky')),
                tone: rw >= 6 ? 'positive' : (rw >= 3 ? 'default' : 'negative'),
            },
            {
                label: 'Savings Velocity',
                value: `${Math.round(sr)}%`,
                subValue: sr >= 50 ? 'Elite' : (sr >= 30 ? 'Solid' : 'Needs Focus'),
                tone: sr >= 40 ? 'positive' : (sr >= 20 ? 'default' : 'negative'),
            },
            {
                label: 'FI Target Progress',
                value: `${fiPct.toFixed(1)}%`,
                subValue: yrsFi === 0 ? 'Achieved' : (Number.isFinite(yrsFi) ? `${Math.round(yrsFi)} yrs left` : '∞ yrs left'),
                tone: 'teal',
            },
            {
                label: 'Monthly Burn',
                value: `₹${Math.round(burn).toLocaleString('en-IN')}`,
                subValue: est ? 'Est. Baseline' : 'Active Rate',
                tone: 'muted',
            },
        ];
    });

    startEdit() {
        const current = this.essentialsService.profile();
        if (current) {
            this.editData.set({
                age: current.age || 30,
                dependents: current.dependents || 0,
                targetRetirementAge: current.targetRetirementAge || 60,
                annualExpenseMultiplier: current.annualExpenseMultiplier || 25,
                insurance: {
                    termCover: current.insurance?.termCover || 0,
                    healthCover: current.insurance?.healthCover || 0
                },
                monthlyExpenseOverride: current.monthlyExpenseOverride || 0,
                monthlyIncomeOverride: current.monthlyIncomeOverride || 0,
                targetRunwayMonths: current.targetRunwayMonths || 6,
                startingNetWorth: current.startingNetWorth || 0,
                startingDate: current.startingDate || '',
                startingRunwayMonths: current.startingRunwayMonths || 1
            });
        }
        this.isEditing.set(true);
    }

    formatDateStr(dStr?: string): string {
        if (!dStr) return 'Beginning of Tracking';
        try {
            const d = new Date(dStr);
            if (isNaN(d.getTime())) return dStr;
            return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        } catch {
            return dStr;
        }
    }

    async quickSetRunway(months: number) {
        this.editData.update(d => ({ ...d, targetRunwayMonths: months }));
        await this.essentialsService.updateProfile({ targetRunwayMonths: months });
    }

    async saveEdit() {
        this.isSaving.set(true);
        try {
            await this.essentialsService.updateProfile(this.editData());
            this.isEditing.set(false);
        } catch (err) {
            console.error('Failed to update profile:', err);
        } finally {
            this.isSaving.set(false);
        }
    }

    cancelEdit() {
        this.isEditing.set(false);
    }

    toggleRunwayInfo() {
        this.showRunwayInfo.update(v => !v);
    }

    toggleFireInfo() {
        this.showFireInfo.update(v => !v);
    }

    toggleTermInfo() {
        this.showTermInfo.update(v => !v);
    }

    @HostListener('document:keydown.escape')
    onEscapeKey() {
        if (this.isEditing()) {
            this.cancelEdit();
        }
    }

    toggleHealthInfo() {
        this.showHealthInfo.update(v => !v);
    }
}

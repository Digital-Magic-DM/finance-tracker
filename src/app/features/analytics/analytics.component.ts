import { Component, inject, computed, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule, CurrencyPipe, DecimalPipe, formatNumber } from '@angular/common';
import { AssetService } from '../../services/asset.service';
import { TransactionService } from '../../services/transaction.service';
import { SnapshotService } from '../../services/snapshot.service';
import { PriceService } from '../../services/price.service';
import { GoogleFinanceService } from '../../services/google-finance.service';
import { EssentialsService } from '../../services/essentials.service';
import {
    computeEmergencyRunwayMonths,
    computeLiquidAssetsInr,
    computeMonthlyLivingExpense,
    getAssetInrValue,
} from '../../shared/utils/portfolio-summary.util';
import { TransactionType, AssetType, getAssetAppSource, ASSET_TYPE_LABELS, CustomChartConfig } from '../../models/finance.models';
import { NetworthChartComponent } from '../../shared/networth-chart/networth-chart.component';
import { toSignal } from '@angular/core/rxjs-interop';
import { AnalyticsBuilderService } from '../../services/analytics-builder.service';
import { CustomAnalyticsBuilderComponent } from './custom-analytics-builder/custom-analytics-builder.component';
import { DynamicChartComponent, DynamicChartDataset } from '../../shared/dynamic-chart/dynamic-chart.component';
import {
    PageControlBarComponent,
    HeroSummaryCardComponent,
    HeroMetricItem,
} from '../../shared/ui';

export type AnalyticsTimeframe = '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL';

@Component({
    selector: 'app-analytics',
    standalone: true,
    imports: [
        CommonModule,
        CurrencyPipe,
        DecimalPipe,
        NetworthChartComponent,
        CustomAnalyticsBuilderComponent,
        DynamicChartComponent,
        PageControlBarComponent,
        HeroSummaryCardComponent,
    ],
    templateUrl: './analytics.component.html',
    styleUrl: './analytics.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class AnalyticsComponent {
    private assetService = inject(AssetService);
    private txService = inject(TransactionService);
    private snapshotService = inject(SnapshotService);
    private analyticsBuilder = inject(AnalyticsBuilderService);
    private priceService = inject(PriceService);
    private googleFinance = inject(GoogleFinanceService);
    private essentialsService = inject(EssentialsService);

    assets = toSignal(this.assetService.getAssets(), { initialValue: [] });
    transactions = toSignal(this.txService.getTransactions(), { initialValue: [] });
    snapshots = toSignal(this.snapshotService.getSnapshots(), { initialValue: [] });

    // Active Timeframe filter
    readonly timeframes: readonly AnalyticsTimeframe[] = ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'];
    selectedTimeframe = signal<AnalyticsTimeframe>('ALL');
    hideAmounts = signal<boolean>(localStorage.getItem('hideAnalyticsAmounts') === 'true');

    // View toggles for built-in charts
    categoryViewMode = signal<'chart' | 'list'>('chart');
    assetAllocationMode = signal<'type' | 'broker'>('type');

    // Custom Analytics builder modal state
    isBuildingCustomChart = signal(false);
    editingChart = signal<CustomChartConfig | null>(null);

    toggleHideAmounts() {
        this.hideAmounts.update((v) => {
            const next = !v;
            localStorage.setItem('hideAnalyticsAmounts', String(next));
            return next;
        });
    }

    setTimeframe(tf: AnalyticsTimeframe) {
        this.selectedTimeframe.set(tf);
    }

    openCreateCustomChart() {
        this.editingChart.set(null);
        this.isBuildingCustomChart.set(true);
    }

    openEditCustomChart(config: CustomChartConfig) {
        this.editingChart.set(config);
        this.isBuildingCustomChart.set(true);
    }

    closeCustomBuilder() {
        this.editingChart.set(null);
        this.isBuildingCustomChart.set(false);
    }

    deleteCustomChart(id: string) {
        if (confirm('Are you sure you want to remove this custom analytics card?')) {
            this.analyticsBuilder.deleteConfig(id);
        }
    }

    // Filter transactions based on active timeframe
    filteredTransactions = computed(() => {
        const tf = this.selectedTimeframe();
        const txs = this.transactions();
        if (tf === 'ALL' || !txs.length) return txs;

        const now = new Date();
        let startTime = 0;
        switch (tf) {
            case '1M':
                startTime = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate()).getTime();
                break;
            case '3M':
                startTime = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate()).getTime();
                break;
            case '6M':
                startTime = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate()).getTime();
                break;
            case 'YTD':
                startTime = new Date(now.getFullYear(), 0, 1).getTime();
                break;
            case '1Y':
                startTime = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()).getTime();
                break;
        }

        return txs.filter(t => {
            const d = this.formatDate(t.date);
            return d.getTime() >= startTime;
        });
    });

    // Custom KPI Widgets
    customWidgets = computed(() => {
        return this.analyticsBuilder.savedConfigs()
            .filter(c => c.displayType === 'widget')
            .map(config => {
                const data = this.analyticsBuilder.computeChartData(config);
                return { config, dataSignal: () => data };
            });
    });

    // Custom Charts (both half-width and full-width)
    customCharts = computed(() => {
        return this.analyticsBuilder.savedConfigs()
            .filter(c => c.displayType !== 'widget')
            .map(config => {
                const data = this.analyticsBuilder.computeChartData(config);
                return { config, dataSignal: () => data };
            });
    });

    // Net Worth History
    networthHistory = computed(() =>
        this.snapshotService.buildNetWorthPoints(this.snapshots(), this.assets())
    );

    // Financial KPI Totals (reactive to timeframe)
    totalIncome = computed(() =>
        this.filteredTransactions()
            .filter(t => t.type === TransactionType.Income || t.type === TransactionType.Sell)
            .reduce((s, t) => s + (t.amount || 0), 0)
    );

    totalExpense = computed(() =>
        this.filteredTransactions()
            .filter(t => t.type === TransactionType.Expense || t.type === TransactionType.Buy)
            .reduce((s, t) => s + (t.amount || 0), 0)
    );

    netSavings = computed(() => this.totalIncome() - this.totalExpense());

    savingsRate = computed(() => {
        const income = this.totalIncome();
        if (income <= 0) return 0;
        return ((income - this.totalExpense()) / income) * 100;
    });

    // Total Portfolio Value
    portfolioValue = computed(() =>
        this.assets().reduce(
            (total, asset) =>
                total + getAssetInrValue(asset, this.priceService.isUSAsset(asset) ? this.googleFinance.usdToInrRate() : 1),
            0
        )
    );

    // Unified Living Expense Monthly Burn Rate (excluding Buy investments)
    monthlyBurnRate = computed(() => {
        const override = this.essentialsService.profile()?.monthlyExpenseOverride;
        if (override && override > 0) return override;
        return computeMonthlyLivingExpense(this.filteredTransactions());
    });

    // Unified Emergency Runway (Cash + Savings + FDs + Liquid MFs + isLiquid in INR / Monthly Living Expense)
    liquidRunwayMonths = computed(() => {
        const liquid = computeLiquidAssetsInr(
            this.assets(),
            (a) => (this.priceService.isUSAsset(a) ? this.googleFinance.usdToInrRate() : 1)
        );
        return computeEmergencyRunwayMonths(liquid, this.monthlyBurnRate());
    });

    private formatNum(val: number, digits = '1.0-0'): string {
        return formatNumber(Number.isFinite(val) ? val : 0, 'en-US', digits);
    }

    private formatSignedInr(val: number): string {
        const safe = Number.isFinite(val) ? val : 0;
        return `${safe >= 0 ? '+' : '-'}₹${this.formatNum(Math.abs(safe), '1.0-0')}`;
    }

    heroMainAmount = computed(() => `₹${this.formatNum(this.portfolioValue(), '1.0-0')}`);

    heroMetrics = computed<HeroMetricItem[]>(() => {
        const net = this.netSavings();
        const rate = this.savingsRate();
        const burn = this.monthlyBurnRate();
        return [
            {
                label: 'Total Cash Inflow',
                value: `₹${this.formatNum(this.totalIncome(), '1.0-0')}`,
                subValue: 'In selected timeframe',
                tone: 'positive',
            },
            {
                label: 'Total Outflow',
                value: `₹${this.formatNum(this.totalExpense(), '1.0-0')}`,
                subValue: 'Spends & investments',
                tone: 'negative',
            },
            {
                label: 'Net Savings',
                value: this.formatSignedInr(net),
                subValue: `${this.formatNum(rate, '1.1-1')}% Savings rate`,
                tone: net >= 0 ? 'positive' : 'negative',
            },
            {
                label: 'Emergency Buffer',
                value: `${this.liquidRunwayMonths()} mo`,
                subValue: `Avg spend: ₹${this.formatNum(burn, '1.0-0')}/mo`,
                tone: 'teal',
                maskable: false,
            },
        ];
    });

    // Cashflow Trajectory Chart Data (Monthly Income vs Expense vs Net Savings)
    cashflowChartData = computed(() => {
        const txs = this.filteredTransactions();
        const monthlyData = new Map<string, { label: string; income: number; expense: number }>();

        txs.forEach(t => {
            const d = this.formatDate(t.date);
            if (isNaN(d.getTime())) return;
            const sortKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            const label = d.toLocaleString('en-IN', { month: 'short', year: '2-digit' });
            const entry = monthlyData.get(sortKey) || { label, income: 0, expense: 0 };

            if (t.type === TransactionType.Income || t.type === TransactionType.Sell) {
                entry.income += Number(t.amount) || 0;
            } else if (t.type === TransactionType.Expense || t.type === TransactionType.Buy) {
                entry.expense += Number(t.amount) || 0;
            }
            monthlyData.set(sortKey, entry);
        });

        // Sort chronologically by YYYY-MM regardless of browser locale
        const sortedEntries = Array.from(monthlyData.entries()).sort(([a], [b]) => a.localeCompare(b));

        const labels = sortedEntries.map(([, e]) => e.label);
        const incomeData = sortedEntries.map(([, e]) => e.income);
        const expenseData = sortedEntries.map(([, e]) => e.expense);
        const savingsData = sortedEntries.map(([, e]) => e.income - e.expense);

        const datasets: DynamicChartDataset[] = [
            {
                label: 'Income',
                data: incomeData,
                backgroundColor: 'rgba(16, 185, 129, 0.85)',
                borderColor: '#10b981',
                borderRadius: 4,
                type: 'bar'
            },
            {
                label: 'Expenses',
                data: expenseData,
                backgroundColor: 'rgba(239, 68, 68, 0.85)',
                borderColor: '#ef4444',
                borderRadius: 4,
                type: 'bar'
            },
            {
                label: 'Net Savings',
                data: savingsData,
                backgroundColor: 'rgba(56, 189, 248, 0.15)',
                borderColor: '#0284c7',
                borderWidth: 2.5,
                fill: false,
                tension: 0.3,
                type: 'line'
            }
        ];

        return { labels, datasets };
    });

    // Category Breakdown
    categoryBreakdown = computed(() => {
        const map: Record<string, number> = {};
        for (const tx of this.filteredTransactions()) {
            if (tx.type === TransactionType.Expense || tx.type === TransactionType.Buy) {
                const cat = tx.category || 'Other';
                map[cat] = (map[cat] || 0) + tx.amount;
            }
        }
        const total = Object.values(map).reduce((s, v) => s + v, 0);
        return Object.entries(map)
            .sort((a, b) => b[1] - a[1])
            .map(([cat, val]) => ({ cat, val, pct: total > 0 ? (val / total) * 100 : 0 }));
    });

    categoryChartData = computed(() => {
        const breakdown = this.categoryBreakdown();
        return {
            labels: breakdown.map(b => b.cat),
            dataset: breakdown.map(b => b.val)
        };
    });

    // Asset Allocation (By Asset Type)
    assetAllocationByType = computed(() => {
        const map: Record<string, number> = {};
        this.assets().forEach(asset => {
            const cp = asset.currentPrice > 0 ? asset.currentPrice : (
                asset.type === AssetType.Cash || asset.type === AssetType.SavingsAccount || asset.type === AssetType.RealEstate || 
                asset.type === AssetType.Bond || asset.type === AssetType.FixedDeposit ? asset.buyPrice : 0
            );
            const fx = this.priceService.isUSAsset(asset) ? this.googleFinance.usdToInrRate() : 1;
            const val = asset.quantity * cp * fx;
            const label = ASSET_TYPE_LABELS[asset.type] || asset.type;
            map[label] = (map[label] || 0) + val;
        });

        const sorted = Object.entries(map).sort((a, b) => b[1] - a[1]);
        return {
            labels: sorted.map(s => s[0]),
            dataset: sorted.map(s => Math.round(s[1]))
        };
    });

    // Asset Allocation (By Platform / Broker)
    assetAllocationByBroker = computed(() => {
        const map: Record<string, number> = {};
        this.assets().forEach(asset => {
            const cp = asset.currentPrice > 0 ? asset.currentPrice : (
                asset.type === AssetType.Cash || asset.type === AssetType.SavingsAccount || asset.type === AssetType.RealEstate || 
                asset.type === AssetType.Bond || asset.type === AssetType.FixedDeposit ? asset.buyPrice : 0
            );
            const fx = this.priceService.isUSAsset(asset) ? this.googleFinance.usdToInrRate() : 1;
            const val = asset.quantity * cp * fx;
            const broker = getAssetAppSource(asset);
            map[broker] = (map[broker] || 0) + val;
        });

        const sorted = Object.entries(map).sort((a, b) => b[1] - a[1]);
        return {
            labels: sorted.map(s => s[0]),
            dataset: sorted.map(s => Math.round(s[1]))
        };
    });

    // Spending by Day of the Week
    dayOfWeekSpending = computed(() => {
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dayTotals = [0, 0, 0, 0, 0, 0, 0];

        this.filteredTransactions().forEach(t => {
            if (t.type === TransactionType.Expense || t.type === TransactionType.Buy) {
                const d = this.formatDate(t.date);
                if (!isNaN(d.getTime())) {
                    dayTotals[d.getDay()] += t.amount || 0;
                }
            }
        });

        return {
            labels: days,
            dataset: dayTotals
        };
    });

    hasDayOfWeekData = computed(() => this.dayOfWeekSpending().dataset.some(v => v > 0));

    private formatDate(date: any): Date {
        if (date instanceof Date) return date;
        if (date?.seconds) return new Date(date.seconds * 1000);
        return new Date(date);
    }
}

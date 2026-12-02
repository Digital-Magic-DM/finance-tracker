import { Component, inject, signal, computed, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule, DecimalPipe, formatNumber } from '@angular/common';
import { Router, ActivatedRoute } from '@angular/router';
import { AssetService } from '../../../services/asset.service';
import { SnapshotService } from '../../../services/snapshot.service';
import { PriceService } from '../../../services/price.service';
import { GoogleFinanceService } from '../../../services/google-finance.service';
import { NetworthChartComponent } from '../../../shared/networth-chart/networth-chart.component';
import { Asset, AssetType, NetWorthPoint } from '../../../models/finance.models';
import {
    PageControlBarComponent,
    HeroSummaryCardComponent,
    HeroMetricItem,
} from '../../../shared/ui';
import { toSignal } from '@angular/core/rxjs-interop';

export type PortfolioAnalysisTab = 'stocks' | 'mutual_funds' | 'bonds' | 'bank_cash' | 'all';

const STOCK_SEGMENT_TYPES: readonly AssetType[] = [
    AssetType.Stock,
    AssetType.USStock,
    AssetType.ETF,
    AssetType.Gold,
    AssetType.Crypto,
    AssetType.Other,
];
const MF_SEGMENT_TYPES: readonly AssetType[] = [AssetType.MutualFund];
const BONDS_SEGMENT_TYPES: readonly AssetType[] = [AssetType.Bond, AssetType.FixedDeposit];
const BANK_CASH_SEGMENT_TYPES: readonly AssetType[] = [AssetType.SavingsAccount, AssetType.Cash];

@Component({
    selector: 'app-portfolio-analysis',
    standalone: true,
    imports: [
        CommonModule,
        DecimalPipe,
        NetworthChartComponent,
        PageControlBarComponent,
        HeroSummaryCardComponent,
    ],
    templateUrl: './portfolio-analysis.component.html',
    styleUrl: './portfolio-analysis.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PortfolioAnalysisComponent implements OnInit {
    private assetService = inject(AssetService);
    private snapshotService = inject(SnapshotService);
    private priceService = inject(PriceService);
    private googleFinance = inject(GoogleFinanceService);
    private router = inject(Router);
    private route = inject(ActivatedRoute);

    assets = toSignal(this.assetService.getAssets(), { initialValue: [] });
    snapshots = toSignal(this.snapshotService.getSnapshots(), { initialValue: [] });

    activeTab = signal<PortfolioAnalysisTab>('stocks');
    hideAmounts = signal<boolean>(false);

    ngOnInit(): void {
        const queryTab = this.route.snapshot.queryParams['tab'];
        if (queryTab && ['stocks', 'mutual_funds', 'bonds', 'bank_cash', 'all'].includes(queryTab)) {
            this.activeTab.set(queryTab as PortfolioAnalysisTab);
        }
    }

    setTab(tab: PortfolioAnalysisTab): void {
        this.activeTab.set(tab);
        this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { tab },
            queryParamsHandling: 'merge',
            replaceUrl: true
        });
    }

    toggleHideAmounts(): void {
        this.hideAmounts.update(v => !v);
    }

    private isSgbAsset(asset: Asset): boolean {
        return (
            asset.type === AssetType.Gold &&
            (!!asset.subType?.includes('SGB') ||
                !!asset.name?.toLowerCase().includes('sgb') ||
                !!asset.name?.toLowerCase().includes('goldbond'))
        );
    }

    private segmentTypesForTab(tab: PortfolioAnalysisTab): readonly AssetType[] {
        switch (tab) {
            case 'stocks':
                return STOCK_SEGMENT_TYPES;
            case 'mutual_funds':
                return MF_SEGMENT_TYPES;
            case 'bonds':
                return BONDS_SEGMENT_TYPES;
            case 'bank_cash':
                return BANK_CASH_SEGMENT_TYPES;
            case 'all':
            default:
                return Object.values(AssetType);
        }
    }

    filteredAssets = computed(() => {
        const all = this.assets();
        const tab = this.activeTab();
        switch (tab) {
            case 'stocks':
                return all.filter(
                    a =>
                        (a.type === AssetType.Stock ||
                            a.type === AssetType.USStock ||
                            a.type === AssetType.ETF ||
                            a.type === AssetType.Crypto ||
                            a.type === AssetType.Other ||
                            (a.type === AssetType.Gold && !this.isSgbAsset(a)))
                );
            case 'mutual_funds':
                return all.filter(a => a.type === AssetType.MutualFund);
            case 'bonds':
                return all.filter(
                    a =>
                        a.type === AssetType.Bond ||
                        a.type === AssetType.FixedDeposit ||
                        this.isSgbAsset(a)
                );
            case 'bank_cash':
                return all.filter(a => a.type === AssetType.SavingsAccount || a.type === AssetType.Cash);
            case 'all':
            default:
                return all;
        }
    });

    currentValue = computed(() => {
        return this.filteredAssets().reduce((sum, a) => sum + this.getAssetValue(a), 0);
    });

    investedValue = computed(() => {
        return this.filteredAssets().reduce((sum, a) => sum + this.getAssetCost(a), 0);
    });

    totalPortfolioValue = computed(() => {
        return this.assets().reduce((sum, a) => sum + this.getAssetValue(a), 0);
    });

    totalGain = computed(() => {
        return this.currentValue() - this.investedValue();
    });

    totalGainPct = computed(() => {
        const inv = this.investedValue();
        if (inv <= 0) return 0;
        return (this.totalGain() / inv) * 100;
    });

    dayGain = computed(() => {
        return this.filteredAssets().reduce((sum, a) => {
            const val = this.getAssetValue(a);
            const pct = (a.dailyChange || 0) / 100;
            return sum + (val * pct);
        }, 0);
    });

    dayGainPct = computed(() => {
        const cur = this.currentValue();
        if (cur <= 0) return 0;
        return (this.dayGain() / cur) * 100;
    });

    chartPoints = computed<NetWorthPoint[]>(() => {
        const assets = this.filteredAssets();
        const snaps = this.snapshots();
        const tab = this.activeTab();
        return this.snapshotService.buildSegmentPoints(
            snaps,
            assets,
            this.segmentTypesForTab(tab),
            tab === 'all'
        );
    });

    pageTitle = computed(() => {
        const tab = this.activeTab();
        if (tab === 'mutual_funds') return 'MF Portfolio analysis';
        if (tab === 'bonds') return 'Bonds & Fixed Income analysis';
        if (tab === 'bank_cash') return 'Bank & Cash analysis';
        if (tab === 'all') return 'Overall Portfolio analysis';
        return 'Stocks Portfolio analysis';
    });

    seriesLabel = computed(() => {
        const tab = this.activeTab();
        if (tab === 'mutual_funds') return 'MF Value';
        if (tab === 'bonds') return 'Bonds & FD Value';
        if (tab === 'bank_cash') return 'Bank & Cash';
        if (tab === 'all') return 'Total Portfolio';
        return 'Stocks Value';
    });

    private formatNum(val: number, digits = '1.2-2'): string {
        return formatNumber(Number.isFinite(val) ? val : 0, 'en-US', digits);
    }

    private formatSignedInr(val: number): string {
        const safe = Number.isFinite(val) ? val : 0;
        return `${safe >= 0 ? '+' : '-'}₹${this.formatNum(Math.abs(safe), '1.2-2')}`;
    }

    private formatSignedPct(val: number): string {
        const safe = Number.isFinite(val) ? val : 0;
        return `${safe >= 0 ? '+' : ''}${this.formatNum(safe, '1.2-2')}%`;
    }

    summaryMetrics = computed<HeroMetricItem[]>(() => {
        const activeCount = this.filteredAssets().length;
        const totalVal = this.totalPortfolioValue();
        const weight = totalVal > 0 ? Math.round((this.currentValue() / totalVal) * 100) : 0;

        return [
            {
                label: 'Total Returns',
                value: this.formatSignedInr(this.totalGain()),
                subValue: `${this.formatSignedPct(this.totalGainPct())} overall`,
                tone: this.totalGain() >= 0 ? 'positive' : 'negative',
            },
            {
                label: '1D Day Change',
                value: this.formatSignedInr(this.dayGain()),
                subValue: `${this.formatSignedPct(this.dayGainPct())} today`,
                tone: this.dayGain() >= 0 ? 'positive' : 'negative',
            },
            {
                label: 'Active Holdings',
                value: String(activeCount),
                subValue: 'Assets in segment',
                tone: 'teal',
                maskable: false,
            },
            {
                label: 'Portfolio Weight',
                value: `${weight}%`,
                subValue: 'Of total tracked',
                tone: 'teal',
                maskable: false,
            },
        ];
    });

    getAssetValue(asset: Asset): number {
        const fx = this.priceService.isUSAsset(asset) ? this.googleFinance.usdToInrRate() : 1;
        const cp = (asset.currentPrice && asset.currentPrice > 0) ? asset.currentPrice : (asset.buyPrice || 0);
        return (asset.quantity || 0) * cp * fx;
    }

    getAssetCost(asset: Asset): number {
        const fx = this.priceService.isUSAsset(asset) ? this.googleFinance.usdToInrRate() : 1;
        return Number(asset.buyPrice || 0) * Number(asset.quantity || 0) * fx;
    }

    goBack(): void {
        const tab = this.activeTab();
        const backTab = tab === 'all' ? 'stocks' : tab;
        this.router.navigate(['/app/assets'], {
            queryParams: { tab: backTab }
        });
    }
}

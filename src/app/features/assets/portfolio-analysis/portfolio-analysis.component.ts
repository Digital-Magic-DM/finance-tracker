import { Component, inject, signal, computed, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule, DecimalPipe, formatNumber } from '@angular/common';
import { Router, ActivatedRoute } from '@angular/router';
import { AssetService } from '../../../services/asset.service';
import { SnapshotService } from '../../../services/snapshot.service';
import { NetworthChartComponent } from '../../../shared/networth-chart/networth-chart.component';
import { Asset, AssetType, NetWorthPoint } from '../../../models/finance.models';
import {
    PageControlBarComponent,
    HeroSummaryCardComponent,
    HeroMetricItem,
} from '../../../shared/ui';
import { toSignal } from '@angular/core/rxjs-interop';

export type PortfolioAnalysisTab = 'stocks' | 'mutual_funds' | 'bonds' | 'all';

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
    private router = inject(Router);
    private route = inject(ActivatedRoute);

    assets = toSignal(this.assetService.getAssets(), { initialValue: [] });
    snapshots = toSignal(this.snapshotService.getSnapshots(), { initialValue: [] });

    activeTab = signal<PortfolioAnalysisTab>('stocks');
    hideAmounts = signal<boolean>(false);

    ngOnInit(): void {
        const queryTab = this.route.snapshot.queryParams['tab'];
        if (queryTab && ['stocks', 'mutual_funds', 'bonds', 'all'].includes(queryTab)) {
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

    filteredAssets = computed(() => {
        const all = this.assets();
        const tab = this.activeTab();
        switch (tab) {
            case 'stocks':
                return all.filter(a => a.type === AssetType.Stock || a.type === AssetType.USStock || a.type === AssetType.Gold);
            case 'mutual_funds':
                return all.filter(a => a.type === AssetType.MutualFund);
            case 'bonds':
                return all.filter(a => a.type === AssetType.Bond || a.type === AssetType.FixedDeposit);
            case 'all':
            default:
                return all.filter(a => a.type !== AssetType.Cash && a.type !== AssetType.SavingsAccount);
        }
    });

    currentValue = computed(() => {
        return this.filteredAssets().reduce((sum, a) => sum + (this.getAssetValue(a)), 0);
    });

    investedValue = computed(() => {
        return this.filteredAssets().reduce((sum, a) => sum + (Number(a.buyPrice || 0) * Number(a.quantity || 0)), 0);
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
        return this.snapshotService.buildNetWorthPoints(snaps, assets);
    });

    pageTitle = computed(() => {
        const tab = this.activeTab();
        if (tab === 'mutual_funds') return 'MF Portfolio analysis';
        if (tab === 'bonds') return 'Bonds & Fixed Income analysis';
        if (tab === 'all') return 'Overall Portfolio analysis';
        return 'Portfolio analysis';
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
        const totalAssets = this.assets().length;
        const activeCount = this.filteredAssets().length;
        const weight = totalAssets > 0 ? Math.round((activeCount / totalAssets) * 100) : 100;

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
        const cp = (asset.currentPrice && asset.currentPrice > 0) ? asset.currentPrice : (asset.buyPrice || 0);
        return (asset.quantity || 0) * cp;
    }

    goBack(): void {
        this.router.navigate(['/app/assets'], {
            queryParams: { tab: this.activeTab() }
        });
    }
}

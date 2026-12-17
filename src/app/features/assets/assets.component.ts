import { Component, inject, signal, computed, effect, viewChild, NgZone, ChangeDetectorRef, OnInit, ChangeDetectionStrategy, HostListener } from '@angular/core';
import { CommonModule, CurrencyPipe, DecimalPipe, formatNumber } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { AssetService } from '../../services/asset.service';
import { GoalService } from '../../services/goal.service';
import { GOAL_CATEGORY_CONFIG } from '../../models/goal.models';
import { PriceService } from '../../services/price.service';
import { GoogleFinanceService } from '../../services/google-finance.service';
import { SnackbarService } from '../../services/snackbar.service';
import { TickerRegistryService } from '../../services/ticker-registry.service';
import { BondLookupService } from '../../services/bond-lookup.service';
import { CompanyLogoService } from '../../services/company-logo.service';
import { Asset, AssetType, getAssetAppSource } from '../../models/finance.models';
import { toSignal } from '@angular/core/rxjs-interop';
import { ImportDataComponent } from '../settings/import-data/import-data.component';
import { ConfirmDeleteModalComponent } from '../../shared/confirm-delete-modal/confirm-delete-modal.component';
import { LocationPickerComponent } from '../../shared/location-picker/location-picker.component';
import {
    FloatingMenuTriggerDirective,
    PageControlBarComponent,
    HeroSummaryCardComponent,
    HeroMetricItem,
    CustomSelectDirective,
    EmptyStateComponent,
} from '../../shared/ui';
import { SipService } from '../../services/sip.service';
import { toLocalDateKey } from '../../shared/utils/date.util';
import {
    computePortfolioSummary,
    getAssetInrCost,
    getAssetInrDayGain,
    getAssetInrValue,
    getAssetNativeDayGain,
    getAssetNativeValue,
    hasAssetDayChange,
    isNonMarketAssetType,
} from '../../shared/utils/portfolio-summary.util';

type AssetSortField =
    | 'name'
    | 'quantity'
    | 'invested'
    | 'value'
    | 'gain'
    | 'gainPct'
    | 'dayGain'
    | 'upcoming'
    | 'received'
    | 'interestRate'
    | 'annualInterest';

type AssetTableSegment = 'stocks' | 'mf' | 'bonds' | 'bank';

@Component({
    selector: 'app-assets',
    standalone: true,
    imports: [
        CommonModule,
        CurrencyPipe,
        DecimalPipe,
        FormsModule,
        ImportDataComponent,
        LocationPickerComponent,
        FloatingMenuTriggerDirective,
        PageControlBarComponent,
        HeroSummaryCardComponent,
        CustomSelectDirective,
        EmptyStateComponent,
        ConfirmDeleteModalComponent
    ],
    templateUrl: './assets.component.html',
    styleUrl: './assets.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssetsComponent implements OnInit {
    private assetService = inject(AssetService);
    goalService = inject(GoalService);
    private priceService = inject(PriceService);
    public googleFinance = inject(GoogleFinanceService);
    private tickerRegistry = inject(TickerRegistryService);
    private bondLookupService = inject(BondLookupService);
    private snackbar = inject(SnackbarService);
    public logoService = inject(CompanyLogoService);
    public sipService = inject(SipService);
    private ngZone = inject(NgZone);
    private cdr = inject(ChangeDetectorRef);
    private router = inject(Router);
    private route = inject(ActivatedRoute);

    // ── Modern Groww Segment & View States ──
    mainAssetTab = signal<'all' | 'stocks' | 'mutual_funds' | 'bonds' | 'bank_cash'>('all');
    mfSubTab = signal<'dashboard' | 'sips'>('dashboard');
    stockCategoryFilter = signal<'ALL' | 'STOCKS' | 'US_STOCKS' | 'BONDS'>('ALL');
    bondCategoryFilter = signal<'ALL' | 'BONDS' | 'FD'>('ALL');

    readonly stockSuggMenu = viewChild<FloatingMenuTriggerDirective>('stockSuggMenu');

    constructor() {
        effect(() => {
            const modalOpen = this.showModal();
            const type = this.form().type;
            const exchange = this.stockExchange();
            const isStockSearchActive = modalOpen && (type === AssetType.Stock || type === AssetType.ETF);
            if (isStockSearchActive) {
                void this.loadStockData(exchange);
            }
            const suggestions = this.stockSuggestions();
            const menu = this.stockSuggMenu();
            if (!menu) return;

            if (isStockSearchActive && suggestions.length > 0) {
                if (!menu.isOpen()) {
                    menu.open();
                } else if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => menu.reposition());
                }
            } else if (menu.isOpen()) {
                menu.close();
            }
        });
    }

    private isSgbAsset(a: Asset): boolean {
        return (
            a.type === AssetType.Gold &&
            (!!a.subType?.includes('SGB') ||
                !!a.name?.toLowerCase().includes('sgb') ||
                !!a.name?.toLowerCase().includes('goldbond'))
        );
    }

    // ── Segment-Specific Asset Collections ──
    growwStocksAssets = computed(() => {
        const list = this.activeAssets();
        const applySegmentFilters = this.mainAssetTab() !== 'all';
        const cat = applySegmentFilters ? this.stockCategoryFilter() : 'ALL';
        const q = this.searchQuery().trim().toLowerCase();
        let res = list.filter(a => {
            const isStockLike = a.type === AssetType.Stock ||
                                a.type === AssetType.USStock ||
                                a.type === AssetType.ETF ||
                                (a.type === AssetType.Gold && !this.isSgbAsset(a)) ||
                                a.type === AssetType.Crypto ||
                                a.type === AssetType.RealEstate ||
                                a.type === AssetType.Other;
            if (!isStockLike && !(cat === 'BONDS' && a.type === AssetType.Gold)) return false;

            if (cat === 'STOCKS') return this.isIndianAsset(a) && (a.type === AssetType.Stock || a.type === AssetType.ETF);
            if (cat === 'US_STOCKS') return this.isUSAsset(a);
            if (cat === 'BONDS') return a.type === AssetType.Gold;
            return true;
        });

        if (q) {
            res = res.filter(a =>
                (a.name && a.name.toLowerCase().includes(q)) ||
                (a.symbol && a.symbol.toLowerCase().includes(q)) ||
                (a.notes && a.notes.toLowerCase().includes(q))
            );
        }

        const sub = applySegmentFilters ? this.subFilter() : 'all';
        if (sub === 'gainers') res = res.filter(a => this.getGain(a) > 0);
        else if (sub === 'losers') res = res.filter(a => this.getGain(a) < 0);

        return this.sortAssetList(res, 'stocks');
    });

    growwMfAssets = computed(() => {
        let list = this.activeAssets().filter(a => a.type === AssetType.MutualFund);
        const q = this.searchQuery().trim().toLowerCase();
        if (q) {
            list = list.filter(a =>
                (a.name && a.name.toLowerCase().includes(q)) ||
                (a.symbol && a.symbol.toLowerCase().includes(q))
            );
        }
        const sub = this.mainAssetTab() === 'all' ? 'all' : this.subFilter();
        if (sub === 'gainers') list = list.filter(a => this.getGain(a) > 0);
        else if (sub === 'losers') list = list.filter(a => this.getGain(a) < 0);

        return this.sortAssetList(list, 'mf');
    });

    growwBondsAssets = computed(() => {
        const cat = this.mainAssetTab() === 'all' ? 'ALL' : this.bondCategoryFilter();
        let list = this.activeAssets().filter(a => {
            const isBond = a.type === AssetType.Bond || this.isSgbAsset(a);
            const isFd = a.type === AssetType.FixedDeposit;

            if (cat === 'BONDS') return isBond;
            if (cat === 'FD') return isFd;
            return isBond || isFd;
        });
        const q = this.searchQuery().trim().toLowerCase();
        if (q) {
            list = list.filter(a =>
                (a.name && a.name.toLowerCase().includes(q)) ||
                (a.symbol && a.symbol.toLowerCase().includes(q)) ||
                (a.subType && a.subType.toLowerCase().includes(q))
            );
        }
        return this.sortAssetList(list, 'bonds');
    });

    onlyBondsAssets = computed(() =>
        this.growwBondsAssets().filter(a => a.type === AssetType.Bond || this.isSgbAsset(a))
    );

    fdOnlyAssets = computed(() =>
        this.growwBondsAssets().filter(a => a.type === AssetType.FixedDeposit)
    );

    bankCashOnlyAssets = computed(() => {
        let list = this.activeAssets().filter(
            a => a.type === AssetType.SavingsAccount || a.type === AssetType.Cash
        );
        const q = this.searchQuery().trim().toLowerCase();
        if (q) {
            list = list.filter(a =>
                (a.name && a.name.toLowerCase().includes(q)) ||
                (a.symbol && a.symbol.toLowerCase().includes(q)) ||
                (a.subType && a.subType.toLowerCase().includes(q))
            );
        }
        return this.sortAssetList(list, 'bank');
    });

    bankAndDepositAssets = computed(() => {
        const tab = this.mainAssetTab();
        if (tab === 'bank_cash') return this.bankCashOnlyAssets();
        if (tab === 'bonds') return this.fdOnlyAssets();
        return this.sortAssetList([...this.fdOnlyAssets(), ...this.bankCashOnlyAssets()], 'bank');
    });

    allVisibleAssets = computed(() => [
        ...this.growwStocksAssets(),
        ...this.growwMfAssets(),
        ...this.growwBondsAssets(),
        ...this.bankCashOnlyAssets(),
    ]);

    // ── Segment Financial Totals ──
    stocksInvested = computed(() => this.growwStocksAssets().reduce((sum, a) => sum + getAssetInrCost(a, this.getFxRate(a)), 0));
    stocksCurrentVal = computed(() => this.growwStocksAssets().reduce((sum, a) => sum + getAssetInrValue(a, this.getFxRate(a)), 0));
    stocksTotalGain = computed(() => this.stocksCurrentVal() - this.stocksInvested());
    stocksTotalGainPct = computed(() => {
        const inv = this.stocksInvested();
        return inv > 0 ? (this.stocksTotalGain() / inv) * 100 : 0;
    });
    stocks1DGain = computed(() => {
        return this.growwStocksAssets().reduce((sum, a) => {
            if (!a.currentPrice || !a.dailyChange) return sum;
            return sum + (a.quantity * a.currentPrice * this.getFxRate(a) * (a.dailyChange / 100));
        }, 0);
    });
    stocks1DGainPct = computed(() => {
        const val = this.stocksCurrentVal();
        return val > 0 ? (this.stocks1DGain() / val) * 100 : 0;
    });

    mfInvested = computed(() => this.growwMfAssets().reduce((sum, a) => sum + (a.buyPrice * a.quantity), 0));
    mfCurrentVal = computed(() => this.growwMfAssets().reduce((sum, a) => sum + ((a.currentPrice > 0 ? a.currentPrice : a.buyPrice) * a.quantity), 0));
    mfTotalGain = computed(() => this.mfCurrentVal() - this.mfInvested());
    mfTotalGainPct = computed(() => {
        const inv = this.mfInvested();
        return inv > 0 ? (this.mfTotalGain() / inv) * 100 : 0;
    });
    mf1DGain = computed(() => {
        return this.growwMfAssets().reduce((sum, a) => {
            if (!a.currentPrice || !a.dailyChange) return sum;
            return sum + (a.quantity * a.currentPrice * (a.dailyChange / 100));
        }, 0);
    });
    mf1DGainPct = computed(() => {
        const val = this.mfCurrentVal();
        return val > 0 ? (this.mf1DGain() / val) * 100 : 0;
    });

    mfOverallXirr = computed(() => {
        const mfs = this.growwMfAssets();
        if (mfs.length === 0) return 0;
        const inv = this.mfInvested();
        const val = this.mfCurrentVal();
        if (inv <= 0 || val <= 0) return 0;

        let totalWeightedYears = 0;
        const now = Date.now();
        for (const a of mfs) {
            const pTime = a.purchaseDate ? new Date(a.purchaseDate).getTime() : (now - 365 * 86400000);
            const y = Math.max(0.1, (now - pTime) / (365.25 * 86400000));
            totalWeightedYears += y * ((a.buyPrice * a.quantity) / inv);
        }
        const avgYears = Math.max(0.1, totalWeightedYears || 1);
        const cagr = (Math.pow(val / inv, 1 / avgYears) - 1) * 100;
        return Math.round(cagr * 100) / 100;
    });

    bondsInvested = computed(() =>
        this.growwBondsAssets().reduce((sum, a) => sum + getAssetInrCost(a, this.getFxRate(a)), 0)
    );

    bondsReceived = computed(() => {
        return this.growwBondsAssets()
            .filter(a => a.type === AssetType.Bond || a.type === AssetType.FixedDeposit || this.isSgbAsset(a))
            .reduce((sum, a) => sum + this.getBondReceivedInterest(a), 0);
    });

    bondsUpcoming = computed(() => {
        return this.growwBondsAssets()
            .filter(a => a.type === AssetType.Bond || a.type === AssetType.FixedDeposit || this.isSgbAsset(a))
            .reduce((sum, a) => sum + this.getBondUpcomingInterest(a), 0);
    });

    bondsMaturity = computed(() => this.bondsInvested() + this.bondsUpcoming());

    bankSavingsTotal = computed(() =>
        this.bankCashOnlyAssets()
            .filter(a => a.type === AssetType.SavingsAccount)
            .reduce((sum, a) => sum + getAssetInrValue(a, this.getFxRate(a)), 0)
    );

    bankCashTotal = computed(() =>
        this.bankCashOnlyAssets()
            .filter(a => a.type === AssetType.Cash)
            .reduce((sum, a) => sum + getAssetInrValue(a, this.getFxRate(a)), 0)
    );

    fdTotal = computed(() =>
        this.fdOnlyAssets().reduce((sum, a) => sum + getAssetInrValue(a, this.getFxRate(a)), 0)
    );

    bankAnnualInterest = computed(() =>
        this.bankCashOnlyAssets().reduce((sum, a) => sum + this.getAnnualInterest(a), 0)
    );

    allPortfolioSummary = computed(() =>
        computePortfolioSummary(this.allVisibleAssets(), (a) => this.getFxRate(a))
    );

    allAssetsInvested = computed(() => this.allPortfolioSummary().investedValue);

    allAssetsCurrentVal = computed(() => this.allPortfolioSummary().currentValue);

    allAssetsTotalGain = computed(() => this.allPortfolioSummary().totalGain);

    allAssetsTotalGainPct = computed(() => this.allPortfolioSummary().totalGainPct);

    allAssets1DGain = computed(() => this.allPortfolioSummary().dayGain);

    allAssets1DGainPct = computed(() => this.allPortfolioSummary().dayGainPct);

    allMainAmount = computed(() => `₹${this.formatNum(this.allAssetsCurrentVal(), '1.2-2')}`);

    allHeroMetrics = computed<HeroMetricItem[]>(() => [
        {
            label: 'Invested value',
            value: `₹${this.formatNum(this.allAssetsInvested(), '1.2-2')}`,
        },
        {
            label: '1D returns',
            value: this.formatSignedInr(this.allAssets1DGain(), '1.2-2'),
            subValue: `(${this.formatSignedPct(this.allAssets1DGainPct())})`,
            tone: this.allAssets1DGain() >= 0 ? 'positive' : 'negative',
        },
        {
            label: 'Total returns',
            value: this.formatSignedInr(this.allAssetsTotalGain(), '1.2-2'),
            subValue: `(${this.formatSignedPct(this.allAssetsTotalGainPct())})`,
            tone: this.allAssetsTotalGain() >= 0 ? 'positive' : 'negative',
        },
        {
            label: 'Bank & Cash',
            value: `₹${this.formatNum(this.bankSavingsTotal() + this.bankCashTotal(), '1.0-0')}`,
            tone: 'teal',
        },
    ]);

    bankCashMainAmount = computed(() =>
        `₹${this.formatNum(this.bankSavingsTotal() + this.bankCashTotal(), '1.0-0')}`
    );

    bankCashHeroMetrics = computed<HeroMetricItem[]>(() => [
        {
            label: 'Savings Accounts',
            value: `₹${this.formatNum(this.bankSavingsTotal(), '1.0-0')}`,
        },
        {
            label: 'Cash in Hand',
            value: `₹${this.formatNum(this.bankCashTotal(), '1.0-0')}`,
        },
        {
            label: 'Est. Annual Interest',
            value: `+₹${this.formatNum(this.bankAnnualInterest(), '1.0-0')}`,
            subValue: '/ yr',
            tone: 'teal',
        },
    ]);

    private formatNum(val: number, digits = '1.2-2'): string {
        return formatNumber(Number.isFinite(val) ? val : 0, 'en-US', digits);
    }

    private formatSignedInr(val: number, digits = '1.2-2'): string {
        const safe = Number.isFinite(val) ? val : 0;
        return `${safe >= 0 ? '+' : '-'}₹${this.formatNum(Math.abs(safe), digits)}`;
    }

    private formatSignedPct(val: number): string {
        const safe = Number.isFinite(val) ? val : 0;
        return `${safe >= 0 ? '+' : ''}${this.formatNum(safe, '1.2-2')}%`;
    }

    stocksMainAmount = computed(() => `₹${this.formatNum(this.stocksCurrentVal(), '1.2-2')}`);

    stocksHeroMetrics = computed<HeroMetricItem[]>(() => [
        {
            label: 'Invested value',
            value: `₹${this.formatNum(this.stocksInvested(), '1.2-2')}`,
        },
        {
            label: '1D returns',
            value: this.formatSignedInr(this.stocks1DGain(), '1.2-2'),
            subValue: `(${this.formatSignedPct(this.stocks1DGainPct())})`,
            tone: this.stocks1DGain() >= 0 ? 'positive' : 'negative',
        },
        {
            label: 'Total returns',
            value: this.formatSignedInr(this.stocksTotalGain(), '1.2-2'),
            subValue: `(${this.formatSignedPct(this.stocksTotalGainPct())})`,
            tone: this.stocksTotalGain() >= 0 ? 'positive' : 'negative',
        },
    ]);

    mfMainAmount = computed(() => `₹${this.formatNum(this.mfCurrentVal(), '1.2-2')}`);

    mfHeroMetrics = computed<HeroMetricItem[]>(() => [
        {
            label: 'Invested value',
            value: `₹${this.formatNum(this.mfInvested(), '1.2-2')}`,
        },
        {
            label: '1D returns',
            value: this.formatSignedInr(this.mf1DGain(), '1.2-2'),
            subValue: `(${this.formatSignedPct(this.mf1DGainPct())})`,
            tone: this.mf1DGain() >= 0 ? 'positive' : 'negative',
        },
        {
            label: 'Total returns',
            value: this.formatSignedInr(this.mfTotalGain(), '1.2-2'),
            subValue: `(${this.formatSignedPct(this.mfTotalGainPct())})`,
            tone: this.mfTotalGain() >= 0 ? 'positive' : 'negative',
        },
        {
            label: 'XIRR',
            value: `${this.formatNum(this.mfOverallXirr(), '1.2-2')}%`,
            tone: 'teal',
            maskable: false,
        },
    ]);

    sipMainAmount = computed(() => `₹${this.formatNum(this.totalMonthlySipAmount(), '1.0-0')}`);

    isBankCashSummary = computed(
        () => this.mainAssetTab() === 'bank_cash' || (this.onlyBondsAssets().length === 0 && this.fdOnlyAssets().length > 0 && this.bondCategoryFilter() === 'FD')
    );

    bondsMainAmount = computed(() => `₹${this.formatNum(this.bondsInvested(), '1.0-0')}`);

    bondsHeroMetrics = computed<HeroMetricItem[]>(() => {
        if (this.bondCategoryFilter() === 'FD') {
            return [
                {
                    label: 'Fixed Deposits',
                    value: `₹${this.formatNum(this.fdTotal(), '1.0-0')}`,
                },
                {
                    label: 'Est. Annual Interest',
                    value: `+₹${this.formatNum(this.fdOnlyAssets().reduce((s, a) => s + this.getAnnualInterest(a), 0), '1.0-0')}`,
                    subValue: '/ yr',
                    tone: 'teal',
                },
                {
                    label: 'Total maturity',
                    value: `₹${this.formatNum(this.fdOnlyAssets().reduce((s, a) => s + this.getFdMaturityValue(a), 0), '1.0-0')}`,
                    tone: 'teal',
                },
            ];
        }
        return [
            {
                label: 'Fixed Deposits',
                value: `₹${this.formatNum(this.fdTotal(), '1.0-0')}`,
            },
            {
                label: 'Received',
                value: `₹${this.formatNum(this.bondsReceived(), '1.0-0')}`,
                dashedUnderline: true,
            },
            {
                label: 'Upcoming',
                value: `₹${this.formatNum(this.bondsUpcoming(), '1.0-0')}`,
                dashedUnderline: true,
            },
            {
                label: 'Total maturity',
                value: `₹${this.formatNum(this.bondsMaturity(), '1.0-0')}`,
                tone: 'teal',
            },
        ];
    });

    private getFixedIncomeRate(asset: Asset): number {
        if (asset.type === AssetType.Cash) return 0;
        if (asset.interestRate !== undefined && asset.interestRate !== null && Number.isFinite(asset.interestRate)) {
            return Math.max(0, asset.interestRate);
        }
        if (asset.type === AssetType.FixedDeposit) return 7.0;
        if (asset.type === AssetType.SavingsAccount) return 3.5;
        if (this.isSgbAsset(asset)) return 2.5;
        if (asset.type === AssetType.Bond) return 7.5;
        return 0;
    }

    getBondUpcomingInterest(asset: Asset): number {
        const tenureMonths = this.calculateTenureMonths(asset.maturityDate);
        if (tenureMonths <= 0) return 0;
        const rate = this.getFixedIncomeRate(asset) / 100;
        const inv = getAssetInrCost(asset, this.getFxRate(asset));
        return Math.round(inv * rate * (tenureMonths / 12));
    }

    getBondReceivedInterest(asset: Asset): number {
        if (!asset.purchaseDate) return 0;
        const pTime = new Date(asset.purchaseDate).getTime();
        if (isNaN(pTime)) return 0;
        const now = Date.now();
        let endTime = now;
        if (asset.maturityDate) {
            const matTime = new Date(asset.maturityDate).getTime();
            if (!isNaN(matTime)) {
                endTime = Math.min(now, matTime);
            }
        }
        const elapsedYears = Math.max(0, (endTime - pTime) / (365.25 * 86400000));
        const rate = this.getFixedIncomeRate(asset) / 100;
        const inv = getAssetInrCost(asset, this.getFxRate(asset));
        return Math.round(inv * rate * elapsedYears);
    }

    getBondMaturityValue(asset: Asset): number {
        return Math.round(getAssetInrCost(asset, this.getFxRate(asset))) + this.getBondUpcomingInterest(asset);
    }

    getFdMaturityValue(asset: Asset): number {
        const tenureMonths = this.calculateTenureMonths(asset.maturityDate);
        const rate = this.getBankRate(asset) / 100;
        const inv = getAssetInrCost(asset, this.getFxRate(asset));
        return Math.round(inv * (1 + rate * (tenureMonths / 12)));
    }

    getBankRate(asset: Asset): number {
        return this.getFixedIncomeRate(asset);
    }

    getAnnualInterest(asset: Asset): number {
        if (asset.type === AssetType.Cash) return 0;
        return getAssetInrValue(asset, this.getFxRate(asset)) * (this.getBankRate(asset) / 100);
    }

    getBankAccountBadge(asset: Asset): string {
        if (asset.type === AssetType.SavingsAccount) return 'Savings Account';
        if (asset.type === AssetType.FixedDeposit) return 'Fixed Deposit';
        if (asset.type === AssetType.Cash) return 'Cash in Hand';
        return this.getTypeLabel(asset.type);
    }

    setBondCategoryFilter(cat: 'ALL' | 'BONDS' | 'FD') {
        this.bondCategoryFilter.set(cat);
    }

    // Active SIPs list from SipService sorted by due date
    activeSipsList = computed(() => {
        const sips = this.sipService.sips().filter(s => s.status === 'Active' || !s.status);
        return [...sips].sort((a, b) => (a.sipDay || 0) - (b.sipDay || 0));
    });

    totalMonthlySipAmount = computed(() => {
        const list = this.activeSipsList();
        if (list.length === 0) return 0;
        return list.reduce((sum, s) => sum + (s.amount || 0), 0);
    });

    calculateTenureMonths(maturityDate?: string): number {
        if (!maturityDate) return 0;
        const mat = new Date(maturityDate);
        if (isNaN(mat.getTime())) return 0;
        const now = new Date();
        const diff = (mat.getFullYear() - now.getFullYear()) * 12 + (mat.getMonth() - now.getMonth());
        return Math.max(0, diff);
    }

    getAssetXirr(asset: Asset): number {
        const gainPct = this.getGainPct(asset);
        if (!asset.purchaseDate) return Math.round(gainPct * 10) / 10;
        const now = Date.now();
        const pDate = new Date(asset.purchaseDate).getTime();
        if (isNaN(pDate)) return Math.round(gainPct * 10) / 10;
        const years = Math.max(0.1, (now - pDate) / (365.25 * 86400000));
        const cagr = (Math.pow(1 + Math.max(-0.99, gainPct / 100), 1 / years) - 1) * 100;
        return Math.round(cagr * 10) / 10;
    }

    getSparkline(asset: Asset): { path: string; color: string; isPositive: boolean } {
        const change = asset.dailyChange || 0;
        const gainPct = this.getGainPct(asset);
        const isPositive = change !== 0 ? change >= 0 : gainPct >= 0;
        const color = isPositive ? '#00D09C' : '#EB5B3C';

        const name = asset.name || asset.symbol || 'ASSET';
        let seed = 0;
        for (let i = 0; i < name.length; i++) {
            seed = (seed * 31 + name.charCodeAt(i)) % 1000;
        }
        const y1 = isPositive ? 20 - (seed % 6) : 8 + (seed % 6);
        const y2 = isPositive ? 10 - (seed % 5) : 18 + (seed % 5);
        const y3 = isPositive ? 16 + (seed % 4) : 12 - (seed % 4);
        const y4 = isPositive ? 4 + (seed % 5) : 24 - (seed % 5);

        const path = `M 2 ${y1} C 22 ${y2}, 44 ${y3}, 78 ${y4}`;
        return { path, color, isPositive };
    }

    getSipDueDate(sip: any): { day: string; month: string } {
        const dayNum = sip.sipDay || 2;
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const maxDaysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
        const nextDate = new Date(now.getFullYear(), now.getMonth(), Math.min(dayNum, maxDaysInMonth));
        if (nextDate.getTime() < startOfToday) {
            const nextMonthMax = new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate();
            nextDate.setFullYear(now.getFullYear(), now.getMonth() + 1, Math.min(dayNum, nextMonthMax));
        }
        const day = String(nextDate.getDate()).padStart(2, '0');
        const month = nextDate.toLocaleString('en-IN', { month: 'short' });
        return { day, month };
    }

    openAnalysisModal() {
        FloatingMenuTriggerDirective.closeAll();
        this.router.navigate(['/app/assets/analysis'], {
            queryParams: { tab: this.mainAssetTab() }
        });
    }

    setMainAssetTab(tab: 'all' | 'stocks' | 'mutual_funds' | 'bonds' | 'bank_cash') {
        this.mainAssetTab.set(tab);
        FloatingMenuTriggerDirective.closeAll();
    }

    setMfSubTab(sub: 'dashboard' | 'sips') {
        this.mfSubTab.set(sub);
    }

    setStockCategoryFilter(cat: 'ALL' | 'STOCKS' | 'US_STOCKS' | 'BONDS') {
        this.stockCategoryFilter.set(cat);
    }

    private readonly ISIN_REGEX = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/i;

    isIsinCode(val?: string): boolean {
        return !!val && this.ISIN_REGEX.test(val.trim());
    }

    getDisplayCompanyName(asset: Asset): string {
        const name = (asset.name || '').trim();
        const symbol = (asset.symbol || '').trim();

        if (name && !this.isIsinCode(name)) {
            return name;
        }
        if (symbol && !this.isIsinCode(symbol)) {
            return symbol;
        }

        const isin = this.isIsinCode(symbol) ? symbol : (this.isIsinCode(name) ? name : (asset.isin || '').trim());
        if (isin) {
            const mapped = this.tickerRegistry.lookupIsin(isin);
            if (mapped) {
                return mapped.replace(/\.(NS|BO)$/i, '');
            }
        }

        return name || symbol || 'Unnamed Asset';
    }

    ngOnInit() {
        const queryTab = this.route.snapshot.queryParams['tab'];
        if (queryTab && ['all', 'stocks', 'mutual_funds', 'bonds', 'bank_cash'].includes(queryTab)) {
            this.mainAssetTab.set(queryTab as 'all' | 'stocks' | 'mutual_funds' | 'bonds' | 'bank_cash');
        }
        // Lazily load ticker registry for ISIN fallback display & price lookups
        this.tickerRegistry.ensureLoaded().then(() => this.cdr.markForCheck()).catch(() => { });
        // Fetch live USD to INR exchange rate on component initialization
        this.googleFinance.fetchUsdInrRate().catch(() => { });
    }

    assets = toSignal(this.assetService.getAssets(), { initialValue: [] });
    locallyDeletedIds = signal<Set<string>>(new Set());

    // Active assets excluding any items deleted in the current session
    activeAssets = computed(() => {
        const deleted = this.locallyDeletedIds();
        if (deleted.size === 0) return this.assets();
        return this.assets().filter(a => !a.id || !deleted.has(a.id));
    });
    showModal = signal(false);
    showImport = signal(false);
    editingId = signal<string | null>(null);
    saving = signal(false);
    refreshingMFs = signal(false);
    refreshingStocks = signal(false);
    refreshingAssetId = signal<Set<string>>(new Set());
    lastRefreshed = signal<string>('');

    // Multi-select state
    selectMode = signal(false);
    selectedIds = signal<Set<string>>(new Set());
    deleting = signal(false);
    showDeleteModal = signal(false);
    assetsPendingDeletion = signal<Asset[]>([]);

    deleteTotalInvested = computed(() => {
        return this.assetsPendingDeletion().reduce(
            (sum, a) => sum + getAssetInrCost(a, this.getFxRate(a)),
            0
        );
    });

    deleteTotalValue = computed(() => {
        return this.assetsPendingDeletion().reduce(
            (sum, a) => sum + getAssetInrValue(a, this.getFxRate(a)),
            0
        );
    });

    assetTypes = Object.values(AssetType);
    AssetType = AssetType;

    // Top horizontal tabs & filters
    subFilter = signal<'all' | 'investments' | 'gainers' | 'losers'>('all');
    searchQuery = signal<string>('');
    hideAmounts = signal<boolean>(this.readHideAmountsPref());

    // Independent sorting state per table segment
    tableSorts = signal<Record<AssetTableSegment, { field: AssetSortField; direction: 'asc' | 'desc' }>>({
        stocks: { field: 'value', direction: 'desc' },
        mf: { field: 'value', direction: 'desc' },
        bonds: { field: 'invested', direction: 'desc' },
        bank: { field: 'value', direction: 'desc' },
    });

    private readHideAmountsPref(): boolean {
        try {
            return typeof localStorage !== 'undefined' && localStorage.getItem('hideAssetAmounts') === 'true';
        } catch {
            return false;
        }
    }

    sortFieldFor(segment: AssetTableSegment): AssetSortField {
        return this.tableSorts()[segment].field;
    }

    toggleSort(segment: AssetTableSegment, field: AssetSortField) {
        this.tableSorts.update((prev) => {
            const cur = prev[segment];
            const nextDir: 'asc' | 'desc' =
                cur.field === field
                    ? (cur.direction === 'asc' ? 'desc' : 'asc')
                    : (field === 'name' ? 'asc' : 'desc');
            return { ...prev, [segment]: { field, direction: nextDir } };
        });
    }

    getSortIcon(segment: AssetTableSegment, field: AssetSortField): string {
        const cur = this.tableSorts()[segment];
        if (cur.field !== field) return 'unfold_more';
        return cur.direction === 'asc' ? 'arrow_upward' : 'arrow_downward';
    }

    sortAssetList(list: Asset[], segment: AssetTableSegment): Asset[] {
        const { field, direction } = this.tableSorts()[segment];
        const dir = direction === 'asc' ? 1 : -1;

        return [...list].sort((a, b) => {
            let diff = 0;
            switch (field) {
                case 'name':
                    diff = this.getDisplayCompanyName(a).localeCompare(this.getDisplayCompanyName(b));
                    break;
                case 'quantity':
                    diff = (a.quantity || 0) - (b.quantity || 0);
                    break;
                case 'invested': {
                    diff = getAssetInrCost(a, this.getFxRate(a)) - getAssetInrCost(b, this.getFxRate(b));
                    break;
                }
                case 'value': {
                    diff = getAssetInrValue(a, this.getFxRate(a)) - getAssetInrValue(b, this.getFxRate(b));
                    break;
                }
                case 'gain': {
                    const gainA = this.getGain(a) * this.getFxRate(a);
                    const gainB = this.getGain(b) * this.getFxRate(b);
                    diff = gainA - gainB;
                    break;
                }
                case 'gainPct': {
                    diff = this.getGainPct(a) - this.getGainPct(b);
                    break;
                }
                case 'dayGain': {
                    diff = getAssetInrDayGain(a, this.getFxRate(a)) - getAssetInrDayGain(b, this.getFxRate(b));
                    break;
                }
                case 'upcoming': {
                    diff = this.getBondUpcomingInterest(a) - this.getBondUpcomingInterest(b);
                    break;
                }
                case 'received': {
                    diff = this.getBondReceivedInterest(a) - this.getBondReceivedInterest(b);
                    break;
                }
                case 'interestRate': {
                    diff = this.getBankRate(a) - this.getBankRate(b);
                    break;
                }
                case 'annualInterest': {
                    diff = this.getAnnualInterest(a) - this.getAnnualInterest(b);
                    break;
                }
            }
            return diff * dir;
        });
    }

    getAssetApp(a: Asset): string {
        return getAssetAppSource(a);
    }

    predefinedApps = ['Manual', 'Groww', 'Zerodha', 'INDmoney', 'Ethos', 'Kotak Cherry', 'Wint Wealth', 'Kuvera', 'AngelOne', 'Other'];
    showCustomApp = signal(false);

    // Stock Search
    stockExchange = signal<'NSE' | 'BSE'>('NSE');
    stockSearchQuery = signal<string>('');
    private nseData = signal<any[]>([]);
    private bseData = signal<any[]>([]);

    stockSuggestions = computed(() => {
        const query = this.stockSearchQuery().toUpperCase();
        if (query.length < 2) return [];

        const exchange = this.stockExchange();
        const data = exchange === 'NSE' ? this.nseData() : this.bseData();
        if (data.length === 0) return [];

        return data
            .filter(item => item.symbol.includes(query))
            .slice(0, 10);
    });

    private async loadStockData(exchange: 'NSE' | 'BSE') {
        try {
            if (exchange === 'NSE' && this.nseData().length === 0) {
                const data = await this.tickerRegistry.getNseData();
                this.nseData.set(data);
            } else if (exchange === 'BSE' && this.bseData().length === 0) {
                const data = await this.tickerRegistry.getBseData();
                this.bseData.set(data);
            }
        } catch (err) {
            console.error('Failed to load stock data:', err);
        }
    }

    onStockSearchFocus(menu?: FloatingMenuTriggerDirective) {
        void this.loadStockData(this.stockExchange());
        if (menu && this.stockSuggestions().length > 0 && !menu.isOpen()) {
            menu.open();
        }
    }

    onSelectStock(item: any) {
        // Remove the suffix for better display name if needed, or keep it
        this.updateForm('symbol', item.symbol);
        // Pre-fill name if it was symbol, or keep as is. User can edit name.
        if (!this.form().name) {
            this.updateForm('name', item.symbol.split('.')[0]);
        }
        this.stockSearchQuery.set('');
        this.stockSuggMenu()?.close();
    }

    form = signal<Omit<Asset, 'id'>>({
        name: '',
        type: AssetType.Stock,
        quantity: 0,
        buyPrice: 0,
        currentPrice: 0,
        symbol: '',
        currency: 'INR',
        purchaseDate: new Date(),
        notes: '',
        appSource: 'Manual',
        location: undefined,
        interestRate: undefined,
        maturityDate: undefined,
        subType: undefined,
        isLiquid: true,
        goalId: undefined,
        goalName: undefined
    });

    toggleHideAmounts() {
        this.hideAmounts.update(v => {
            const next = !v;
            try {
                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('hideAssetAmounts', String(next));
                }
            } catch {}
            return next;
        });
    }

    isUSAsset(a: Asset): boolean {
        return this.priceService.isUSAsset(a);
    }

    isIndianAsset(a: Asset): boolean {
        return !this.isUSAsset(a);
    }

    // FX conversion for multi-currency portfolio aggregate (Live from Google Finance / Open Exchange)
    usdToInrRate = computed(() => this.googleFinance.usdToInrRate());
    get USD_TO_INR(): number {
        return this.usdToInrRate();
    }

    getAssetCurrency(a: Asset): 'USD' | 'INR' {
        return this.isUSAsset(a) ? 'USD' : 'INR';
    }

    getFxRate(a: Asset): number {
        return this.isUSAsset(a) ? this.USD_TO_INR : 1;
    }

    // ── Linked Goal Info (Unique Icon & Theme Color) ──
    readonly goalLookup = computed(() => {
        const mapById = new Map<string, { name: string; icon: string; color: string }>();
        const mapByName = new Map<string, { name: string; icon: string; color: string }>();

        for (const g of this.goalService.goals()) {
            const icon = g.icon || (g.category && GOAL_CATEGORY_CONFIG[g.category]?.icon) || 'flag';
            const color = g.color || (g.category && GOAL_CATEGORY_CONFIG[g.category]?.color) || '#06b6d4';
            const info = { name: g.name, icon, color };
            if (g.id) mapById.set(g.id, info);
            if (g.name) mapByName.set(g.name.toLowerCase().trim(), info);
        }

        return { mapById, mapByName };
    });

    getGoalInfo(item?: { goalId?: string; goalName?: string }): { name: string; icon: string; color: string } | null {
        if (!item || (!item.goalId && !item.goalName)) return null;
        const { mapById, mapByName } = this.goalLookup();

        if (item.goalId && mapById.has(item.goalId)) {
            return mapById.get(item.goalId)!;
        }
        if (item.goalName) {
            const normalized = item.goalName.toLowerCase().trim();
            if (mapByName.has(normalized)) {
                return mapByName.get(normalized)!;
            }
            for (const [catKey, config] of Object.entries(GOAL_CATEGORY_CONFIG)) {
                if (normalized.includes(catKey.toLowerCase()) || normalized.includes(config.label.toLowerCase())) {
                    return { name: item.goalName, icon: config.icon, color: config.color };
                }
            }
            return { name: item.goalName, icon: 'flag', color: '#06b6d4' };
        }
        return null;
    }

    getCompanyLogo(asset: Asset): string | null {
        return this.logoService.getLogoUrl(asset);
    }

    onLogoError(asset: Asset): void {
        this.logoService.markLogoFailed(this.logoService.getLogoKey(asset));
    }

    getLogoFallback(asset: Asset) {
        return this.logoService.getFallback(asset);
    }

    isPriceRefreshableStock(a: Asset): boolean {
        if (!a || !a.id) return false;
        if (a.type === AssetType.MutualFund) return false;
        if (this.isNonMarketAsset(a)) return false;
        return a.type === AssetType.Stock ||
               a.type === AssetType.USStock ||
               a.type === AssetType.ETF ||
               this.isUSAsset(a) ||
               !!a.symbol;
    }

    selectedCount = computed(() => this.selectedIds().size);

    getTypeLabel(type: AssetType | string): string {
        const labels: Record<string, string> = {
            [AssetType.Stock]: 'Indian Stocks',
            [AssetType.USStock]: 'US Stocks',
            [AssetType.MutualFund]: 'Mutual Funds',
            [AssetType.FixedDeposit]: 'Fixed Deposits',
            [AssetType.Bond]: 'Bonds',
            [AssetType.ETF]: 'ETFs',
            [AssetType.Gold]: 'Gold',
            [AssetType.Crypto]: 'Crypto',
            [AssetType.RealEstate]: 'Real Estate',
            [AssetType.Cash]: 'Cash',
            [AssetType.SavingsAccount]: 'Savings Account',
            [AssetType.Other]: 'Other'
        };
        return labels[type as string] || type;
    }

    isNonMarketAsset(a: Asset): boolean {
        return isNonMarketAssetType(a);
    }

    getGain(a: Asset) {
        if (a.type === AssetType.Cash || a.type === AssetType.SavingsAccount || !a.currentPrice || a.currentPrice <= 0) return 0;
        return (a.currentPrice - a.buyPrice) * a.quantity;
    }

    getGainPct(a: Asset) {
        if (a.type === AssetType.Cash || a.type === AssetType.SavingsAccount || !a.currentPrice || a.currentPrice <= 0 || !a.buyPrice || a.buyPrice === 0) return 0;
        return ((a.currentPrice - a.buyPrice) / a.buyPrice) * 100;
    }

    getAssetValue(a: Asset) {
        return getAssetNativeValue(a);
    }

    hasAssetDayGain(a: Asset): boolean {
        return hasAssetDayChange(a);
    }

    getAssetDayGain(a: Asset): number {
        return getAssetNativeDayGain(a);
    }

    // ─── Multi-select ────────────────────────────
    onGoalSelected(goalId: string) {
        if (!goalId) {
            this.updateForm('goalId', undefined as any);
            this.updateForm('goalName', undefined as any);
            return;
        }
        const goal = this.goalService.goals().find(g => g.id === goalId);
        this.updateForm('goalId', goalId);
        this.updateForm('goalName', goal ? goal.name : undefined as any);
    }

    toggleSelectMode() {
        if (this.selectMode()) {
            // Exiting select mode — clear selections
            this.selectMode.set(false);
            this.selectedIds.set(new Set());
        } else {
            this.selectMode.set(true);
        }
    }

    toggleAssetSelection(id: string) {
        this.selectedIds.update(set => {
            const next = new Set(set);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    }

    isSelected(id: string): boolean {
        return this.selectedIds().has(id);
    }

    selectAll() {
        const tab = this.mainAssetTab();
        const visibleList =
            tab === 'all'
                ? this.allVisibleAssets()
                : tab === 'stocks'
                    ? this.growwStocksAssets()
                    : tab === 'mutual_funds'
                        ? this.growwMfAssets()
                        : tab === 'bank_cash'
                            ? this.bankCashOnlyAssets()
                            : this.growwBondsAssets();
        const visibleIds = visibleList.filter(a => a.id).map(a => a.id!);
        this.selectedIds.set(new Set(visibleIds));
    }

    deselectAll() {
        this.selectedIds.set(new Set());
    }

    deleteSelected() {
        const ids = this.selectedIds();
        if (ids.size === 0) return;

        const toDelete = this.activeAssets().filter(a => a.id && ids.has(a.id));
        if (toDelete.length === 0) return;

        this.assetsPendingDeletion.set(toDelete);
        this.showDeleteModal.set(true);
    }

    closeDeleteModal(force = false) {
        if (this.deleting() && !force) return;
        this.showDeleteModal.set(false);
        this.assetsPendingDeletion.set([]);
    }

    @HostListener('document:keydown.escape')
    onEscapeKey(): void {
        if (this.showModal()) {
            this.closeModal();
        }
    }

    async confirmDelete() {
        const toDelete = this.assetsPendingDeletion();
        const ids = toDelete.map(a => a.id!).filter(Boolean);
        if (ids.length === 0) {
            this.closeDeleteModal(true);
            return;
        }

        this.deleting.set(true);
        try {
            // Optimistically update local deleted set so the items vanish from UI immediately
            this.locallyDeletedIds.update(set => {
                const next = new Set(set);
                for (const id of ids) next.add(id);
                return next;
            });

            // Remove deleted IDs from current selection
            this.selectedIds.update(set => {
                const next = new Set(set);
                for (const id of ids) {
                    next.delete(id);
                }
                return next;
            });

            if (this.selectedIds().size === 0) {
                this.selectMode.set(false);
            }

            await this.assetService.batchDeleteAssets(ids);

            this.snackbar.show(
                `Successfully deleted ${ids.length} holding${ids.length > 1 ? 's' : ''}`,
                'success'
            );
            this.closeDeleteModal(true);
            this.cdr.markForCheck();
        } catch (err: any) {
            console.error('[Assets] Batch delete failed:', err);
            // Rollback optimistic deletion on error
            this.locallyDeletedIds.update(set => {
                const next = new Set(set);
                for (const id of ids) next.delete(id);
                return next;
            });
            this.snackbar.show('Failed to delete holdings. Please try again.', 'error');
        } finally {
            this.deleting.set(false);
            this.cdr.markForCheck();
        }
    }

    // ─── CRUD ────────────────────────────────────
    openAdd(type?: AssetType, currency?: string) {
        FloatingMenuTriggerDirective.closeAll();
        this.editingId.set(null);
        this.showCustomApp.set(false);
        this.stockSearchQuery.set('');
        let selectedType = type;
        if (!selectedType) {
            const tab = this.mainAssetTab();
            if (tab === 'mutual_funds') {
                selectedType = AssetType.MutualFund;
            } else if (tab === 'bank_cash') {
                selectedType = AssetType.SavingsAccount;
            } else if (tab === 'bonds') {
                const bCat = this.bondCategoryFilter();
                selectedType = bCat === 'FD' ? AssetType.FixedDeposit : AssetType.Bond;
            } else if (this.stockCategoryFilter() === 'US_STOCKS') {
                selectedType = AssetType.USStock;
            } else if (this.stockCategoryFilter() === 'BONDS') {
                selectedType = AssetType.Gold;
            } else {
                selectedType = AssetType.Stock;
            }
        }
        const defaultCurrency = currency || ((selectedType === AssetType.USStock || selectedType === AssetType.Crypto || (this.mainAssetTab() === 'stocks' && this.stockCategoryFilter() === 'US_STOCKS')) ? 'USD' : 'INR');
        const defaultQty = (selectedType === AssetType.FixedDeposit || selectedType === AssetType.RealEstate || selectedType === AssetType.Cash || selectedType === AssetType.SavingsAccount) ? 1 : (selectedType === AssetType.Bond ? 1 : 0);
        const defaultSubType = selectedType === AssetType.Bond ? 'Corporate Bond' : (selectedType === AssetType.FixedDeposit ? 'Bank FD' : undefined);
        const defaultBuyPrice = selectedType === AssetType.Bond ? 1000 : 0;
        this.form.set({
            name: '',
            type: selectedType,
            quantity: defaultQty,
            buyPrice: defaultBuyPrice,
            currentPrice: defaultBuyPrice,
            symbol: '',
            currency: defaultCurrency,
            purchaseDate: new Date(),
            notes: '',
            appSource: 'Manual',
            location: undefined,
            interestRate: selectedType === AssetType.FixedDeposit ? 7.0 : (selectedType === AssetType.SavingsAccount ? 3.5 : (selectedType === AssetType.Bond ? 8.5 : undefined)),
            maturityDate: undefined,
            subType: defaultSubType,
            payoutFrequency: selectedType === AssetType.Bond ? 'Annual' : undefined,
            payoutDates: undefined,
            isLiquid: selectedType !== AssetType.RealEstate
        });
        this.showModal.set(true);
    }

    exportPortfolio() {
        const asts = this.activeAssets();
        if (asts.length === 0) {
            this.snackbar.show('No assets to export', 'info');
            return;
        }
        const rows = [
            ['Name', 'Symbol', 'Type', 'Quantity', 'Buy Price', 'Current Price', 'Currency', 'App Source', 'Notes'],
            ...asts.map((a: any) => [
                `"${(a.name || '').replace(/"/g, '""')}"`,
                `"${(a.symbol || '').replace(/"/g, '""')}"`,
                a.type || '',
                a.quantity.toString(),
                a.buyPrice.toString(),
                (a.currentPrice || 0).toString(),
                a.currency || 'INR',
                `"${(this.getAssetApp(a) || '').replace(/"/g, '""')}"`,
                `"${(a.notes || '').replace(/"/g, '""')}"`
            ]),
        ];
        const csv = rows.map((r) => r.join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `portfolio_export_${toLocalDateKey()}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this.snackbar.show(`Exported ${asts.length} holdings to CSV`, 'success');
    }

    openEdit(a: Asset) {
        FloatingMenuTriggerDirective.closeAll();
        this.stockSearchQuery.set('');
        this.editingId.set(a.id!);
        const isUS = this.isUSAsset(a);
        const source = this.getAssetApp(a);
        const isCustom = !!(source && !this.predefinedApps.filter(p => p !== 'Other').includes(source));
        this.showCustomApp.set(isCustom);
        const isBond = a.type === AssetType.Bond;
        const payoutFreq = a.payoutFrequency || (isBond ? (a.subType === 'Govt Bond (G-Sec)' ? 'Semi-Annual' : 'Annual') : undefined);
        const payoutDates = a.payoutDates || (isBond && a.maturityDate ? this.bondLookupService.calculatePayoutDates(a.maturityDate, payoutFreq) : undefined);

        const isCashOrSavings = a.type === AssetType.Cash || a.type === AssetType.SavingsAccount;
        const totalCashAmt = isCashOrSavings ? (a.quantity * (a.currentPrice > 0 ? a.currentPrice : a.buyPrice)) : a.buyPrice;

        this.form.set({
            ...a,
            quantity: isCashOrSavings ? 1 : a.quantity,
            buyPrice: isCashOrSavings ? totalCashAmt : a.buyPrice,
            currentPrice: isCashOrSavings ? totalCashAmt : a.currentPrice,
            currency: isUS ? 'USD' : (a.currency || 'INR'),
            appSource: source,
            payoutFrequency: payoutFreq,
            payoutDates: payoutDates,
        });
        this.showModal.set(true);
    }

    closeModal() {
        FloatingMenuTriggerDirective.closeAll();
        this.stockSearchQuery.set('');
        this.showModal.set(false);
    }

    updateCashOrSavingsBalance(val: number) {
        const num = isNaN(val) ? 0 : val;
        this.form.update(f => ({
            ...f,
            quantity: 1,
            buyPrice: num,
            currentPrice: num,
            isLiquid: true
        }));
    }

    updateForm(field: keyof Omit<Asset, 'id'>, value: any) {
        this.form.update((f) => {
            const next = { ...f, [field]: value };

            // Clear irrelevant fields when type changes
            if (field === 'type') {
                const type = value as AssetType;
                if (type === AssetType.USStock || type === AssetType.Crypto) {
                    next.currency = 'USD';
                } else if (!this.editingId()) {
                    next.currency = 'INR';
                }
                if (type === AssetType.Cash || type === AssetType.SavingsAccount || type === AssetType.RealEstate || type === AssetType.FixedDeposit) {
                    next.symbol = '';
                }
                if (type === AssetType.Cash || type === AssetType.SavingsAccount || type === AssetType.RealEstate) {
                    next.appSource = 'Manual';
                }
                if (type === AssetType.Cash || type === AssetType.SavingsAccount) {
                    if (!next.quantity || next.quantity <= 0) next.quantity = 1;
                    if (next.buyPrice > 0 && (!next.currentPrice || next.currentPrice <= 0)) {
                        next.currentPrice = next.buyPrice;
                    } else if (next.currentPrice > 0 && (!next.buyPrice || next.buyPrice <= 0)) {
                        next.buyPrice = next.currentPrice;
                    }
                    next.isLiquid = true;
                    if (type === AssetType.SavingsAccount && next.interestRate === undefined) {
                        next.interestRate = 3.5;
                    }
                }
                if (type !== AssetType.RealEstate) {
                    next.location = undefined;
                }
                if (type === AssetType.FixedDeposit) {
                    if (!next.quantity || next.quantity <= 0) next.quantity = 1;
                    if (next.interestRate === undefined) next.interestRate = 7.0;
                    if (!next.subType) next.subType = 'Bank FD';
                    next.isLiquid = true;
                }
                if (type === AssetType.Bond) {
                    if (!next.quantity || next.quantity <= 0) next.quantity = 1;
                    if (!next.subType) next.subType = 'Corporate Bond';
                    if (next.interestRate === undefined) next.interestRate = 8.5;
                    if (!next.buyPrice) next.buyPrice = 1000;
                    if (!next.currentPrice) next.currentPrice = 1000;
                    if (!next.payoutFrequency) next.payoutFrequency = 'Annual';
                }
            }

            // Smart reactive bond adjustments
            if (next.type === AssetType.Bond) {
                if (field === 'subType') {
                    if (value === 'Govt Bond (G-Sec)') {
                        if (next.buyPrice === 1000 || next.buyPrice === 0) {
                            next.buyPrice = 100;
                            next.currentPrice = 100;
                        }
                        if (next.interestRate === 8.5) next.interestRate = 7.18;
                        next.payoutFrequency = 'Semi-Annual';
                    } else if (value === 'Corporate Bond' || value === 'Tax-Free Bond') {
                        if (next.buyPrice === 100 || next.buyPrice === 0) {
                            next.buyPrice = 1000;
                            next.currentPrice = 1000;
                        }
                        next.payoutFrequency = 'Annual';
                    } else if (value === 'Sovereign Gold Bond (SGB)') {
                        next.payoutFrequency = 'Semi-Annual';
                        if (next.interestRate === 8.5) next.interestRate = 2.5;
                    }
                    next.payoutDates = this.bondLookupService.calculatePayoutDates(next.maturityDate, next.payoutFrequency);
                }

                // If user changes buy price on bond, automatically keep current price synced unless customized
                if (field === 'buyPrice' && (!next.currentPrice || next.currentPrice === f.buyPrice)) {
                    next.currentPrice = value;
                }

                // If user updates maturity date or payout frequency, recalculate payout schedule dates automatically
                if (field === 'maturityDate' || field === 'payoutFrequency') {
                    next.payoutDates = this.bondLookupService.calculatePayoutDates(next.maturityDate, next.payoutFrequency);
                }
            }

            return next;
        });
    }

    fetchingBond = signal(false);

    async fetchBondDetails() {
        const isin = (this.form().symbol || '').trim().toUpperCase();
        if (!isin) {
            this.snackbar.show('Please enter a Bond ISIN to fetch details', 'info');
            return;
        }
        if (!this.bondLookupService.isValidISIN(isin)) {
            this.snackbar.show('Invalid ISIN format. Must be 12 characters (e.g. IN0020230085 or INE001A07SD3)', 'error');
            return;
        }

        this.fetchingBond.set(true);
        try {
            const details = await this.bondLookupService.fetchBondDetails(isin);
            if (details) {
                this.form.update(f => {
                    const nextBuyPrice = f.buyPrice > 0 && f.buyPrice !== 1000 ? f.buyPrice : details.defaultBuyPrice;
                    const nextCurrentPrice = f.currentPrice > 0 && f.currentPrice !== 1000 ? f.currentPrice : (f.buyPrice > 0 && f.buyPrice !== 1000 ? f.buyPrice : details.defaultCurrentPrice);
                    const nextQty = f.quantity > 0 ? f.quantity : (details.subType === 'Govt Bond (G-Sec)' ? 100 : 1);

                    return {
                        ...f,
                        name: f.name.trim() && f.name !== 'Unnamed Asset' ? f.name : details.name,
                        symbol: details.isin,
                        subType: details.subType || f.subType,
                        interestRate: details.interestRate !== undefined ? details.interestRate : f.interestRate,
                        maturityDate: details.maturityDate || f.maturityDate,
                        buyPrice: nextBuyPrice,
                        currentPrice: nextCurrentPrice,
                        quantity: nextQty,
                        payoutFrequency: details.payoutFrequency || f.payoutFrequency || 'Semi-Annual',
                        payoutDates: details.payoutDates || f.payoutDates,
                    };
                });
                const rateStr = details.interestRate ? `${details.interestRate}%` : '';
                const matStr = details.maturityDate ? `Due ${details.maturityDate}` : '';
                const payoutStr = details.payoutDates ? `Payout: ${details.payoutDates}` : '';
                const extra = [rateStr, matStr, payoutStr].filter(Boolean).join(' • ');
                this.snackbar.show(`Loaded: ${details.name}${extra ? ' (' + extra + ')' : ''}`, 'success');
            } else {
                this.snackbar.show(`No bond details found for ISIN: ${isin}`, 'info');
            }
        } catch (err: any) {
            console.error('Error fetching bond details:', err);
            this.snackbar.show(err.message || 'Failed to fetch bond details', 'error');
        } finally {
            this.fetchingBond.set(false);
        }
    }

    bondAnnualInterest(): number {
        const f = this.form();
        if (f.type !== AssetType.Bond) return 0;
        const qty = f.quantity || 0;
        const price = f.buyPrice || 0;
        const rate = f.interestRate || 0;
        return (qty * price * rate) / 100;
    }

    bondInstallmentPayout(): { amount: number; label: string } {
        const annual = this.bondAnnualInterest();
        const freq = this.form().payoutFrequency || 'Semi-Annual';
        if (freq === 'Semi-Annual') {
            return { amount: annual / 2, label: 'Every 6 Months' };
        } else if (freq === 'Quarterly') {
            return { amount: annual / 4, label: 'Every 3 Months' };
        } else if (freq === 'Monthly') {
            return { amount: annual / 12, label: 'Every Month' };
        } else if (freq === 'Cumulative') {
            return { amount: annual, label: 'Lump Sum at Maturity' };
        }
        return { amount: annual, label: 'Once a Year' };
    }

    setBondFaceValue(val: number) {
        this.updateForm('buyPrice', val);
        this.updateForm('currentPrice', val);
    }

    updateAppSource(val: string) {
        if (val === 'Other') {
            this.showCustomApp.set(true);
            this.updateForm('appSource', '');
        } else {
            this.showCustomApp.set(false);
            this.updateForm('appSource', val);
        }
    }

    async save() {
        if (this.saving()) return;

        const data = this.form();
        // Validation
        if (!data.name.trim()) {
            this.snackbar.show('Asset name is required', 'error');
            return;
        }
        if (this.showCustomApp() && !data.appSource?.trim()) {
            this.snackbar.show('Please enter a custom broker or app name', 'error');
            return;
        }
        if (data.type === AssetType.RealEstate && (!data.location || !data.location.name?.trim())) {
            this.snackbar.show('Location is required for Real Estate assets', 'error');
            return;
        }
        if (data.quantity <= 0) {
            this.snackbar.show('Quantity must be greater than 0', 'error');
            return;
        }
        if (data.buyPrice < 0 || data.currentPrice < 0) {
            this.snackbar.show('Prices cannot be negative', 'error');
            return;
        }

        this.saving.set(true);
        try {
            const id = this.editingId();

            // Clean data: Firestore doesn't like 'undefined' values
            const cleanData: any = { ...data };
            if ((!cleanData.currentPrice || cleanData.currentPrice <= 0) && this.isNonMarketAsset(cleanData as Asset)) {
                cleanData.currentPrice = cleanData.buyPrice;
            }
            if (cleanData.location === undefined) delete cleanData.location;
            if (!cleanData.notes) delete cleanData.notes;
            if (!cleanData.symbol) delete cleanData.symbol;
            if (!cleanData.appSource) delete cleanData.appSource;
            if (cleanData.interestRate === undefined || cleanData.interestRate === null || isNaN(cleanData.interestRate) || cleanData.interestRate < 0) delete cleanData.interestRate;
            if (!cleanData.maturityDate) delete cleanData.maturityDate;
            if (!cleanData.subType) delete cleanData.subType;
            if (!cleanData.payoutFrequency) delete cleanData.payoutFrequency;
            if (!cleanData.payoutDates) delete cleanData.payoutDates;

            if (id) {
                await this.assetService.updateAsset(id, cleanData);
                this.snackbar.show('Asset updated successfully', 'success');
            } else {
                await this.assetService.addAsset(cleanData);
                this.snackbar.show('Asset added successfully', 'success');
            }
            this.closeModal();
            this.cdr.markForCheck();
        } catch (err: any) {
            console.error('[Assets] Save failed:', err);
            this.snackbar.show(err.message || 'Failed to save asset. Please try again.', 'error');
        } finally {
            this.saving.set(false);
        }
    }

    delete(id: string) {
        const asset = this.activeAssets().find(a => a.id === id);
        if (!asset) return;
        this.assetsPendingDeletion.set([asset]);
        this.showDeleteModal.set(true);
    }

    async refreshMutualFunds(force = false, targetAssets?: Asset[]) {
        if (this.refreshingMFs()) return;
        this.refreshingMFs.set(true);
        try {
            // Only refresh the specified or currently visible Mutual Funds on screen
            const sourceAssets = targetAssets || this.growwMfAssets();
            const mfAssets = sourceAssets.filter(a => a.type === AssetType.MutualFund && !!a.id);

            if (mfAssets.length === 0) {
                this.ngZone.run(() => {
                    this.snackbar.show('No Mutual Funds to refresh in current view.', 'info');
                    this.refreshingMFs.set(false);
                });
                return;
            }

            const result = await this.priceService.refreshAllPrices(mfAssets, force);

            this.ngZone.run(() => {
                this.lastRefreshed.set(new Date().toLocaleTimeString());

                if (result.failed > 0 && result.mfUpdated === 0 && result.unchanged === 0) {
                    this.snackbar.show(`Failed to fetch prices for all ${result.failed} mutual funds.`, 'error');
                } else if (result.mfSkipped > 0 && result.mfUpdated === 0 && result.unchanged === 0) {
                    this.snackbar.show('Mutual Fund NAVs are already up to date for today (NAV updates once daily).', 'info');
                } else if (result.mfUpdated > 0) {
                    const skipText = result.mfSkipped > 0 ? ` (${result.mfSkipped} already up to date)` : '';
                    this.snackbar.show(`${force ? 'Force updated' : 'Successfully refreshed'} ${result.mfUpdated} mutual fund NAVs${skipText}`, 'success');
                } else {
                    this.snackbar.show(force ? 'Mutual Fund prices are up to date.' : 'Mutual Fund prices are already up to date for today.', 'info');
                }

                this.refreshingMFs.set(false);
                this.cdr.markForCheck();
            });
        } catch (err) {
            console.error('[Assets] MF Price refresh failed:', err);
            this.ngZone.run(() => {
                this.snackbar.show('Failed to refresh Mutual Funds. Please try again later.', 'error');
                this.refreshingMFs.set(false);
                this.cdr.markForCheck();
            });
        }
    }

    async refreshStocks(groupAssets?: Asset[]) {
        if (this.refreshingStocks()) return;
        this.refreshingStocks.set(true);
        try {
            // Only refresh the assets passed in (or currently visible screen stocks)
            const targetAssets = groupAssets || this.growwStocksAssets();
            const stockAssets = targetAssets.filter(a => !!a.id && this.isPriceRefreshableStock(a));

            if (stockAssets.length === 0) {
                this.ngZone.run(() => {
                    this.snackbar.show('No stock/market assets to refresh in current view.', 'info');
                    this.refreshingStocks.set(false);
                });
                return;
            }

            const result = await this.priceService.refreshAllPrices(stockAssets);

            this.ngZone.run(() => {
                this.lastRefreshed.set(new Date().toLocaleTimeString());
                const isOnlyUS = stockAssets.every(a => this.isUSAsset(a));
                const label = isOnlyUS ? 'US stock' : (stockAssets.some(a => this.isUSAsset(a)) ? 'stock' : 'Indian stock');

                if (result.failed > 0 && result.updated === 0 && result.unchanged === 0) {
                    this.snackbar.show(`Failed to fetch prices for all ${result.failed} ${label}s.`, 'error');
                } else if (result.failed > 0) {
                    this.snackbar.show(`Refreshed ${label} prices (Updated: ${result.updated}), but ${result.failed} failed.`, 'error');
                } else if (result.updated > 0) {
                    this.snackbar.show(`Successfully refreshed ${result.updated} ${label} price${result.updated > 1 ? 's' : ''}`, 'success');
                } else {
                    this.snackbar.show(`${isOnlyUS ? 'US stock' : 'Stock'} prices are up to date.`, 'info');
                }

                this.refreshingStocks.set(false);
                this.cdr.markForCheck();
            });
        } catch (err) {
            console.error('[Assets] Stock Price refresh failed:', err);
            this.ngZone.run(() => {
                this.snackbar.show('Failed to refresh stocks. Please try again later.', 'error');
                this.refreshingStocks.set(false);
                this.cdr.markForCheck();
            });
        }
    }

    async refreshSingleAsset(asset: Asset) {
        if (!asset.id || this.refreshingAssetId().has(asset.id)) return;
        this.refreshingAssetId.update(s => new Set(s).add(asset.id!));
        try {
            const res = await this.priceService.fetchPriceDetails(asset);
            if (res !== null) {
                const now = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
                const todayStr = this.priceService.getTodayDateString();
                const isUS = this.isUSAsset(asset);
                const updates: Partial<Asset> = {
                    currentPrice: res.price,
                    lastUpdated: now,
                    lastUpdatedDate: todayStr
                };
                if (isUS && asset.currency !== 'USD') {
                    updates.currency = 'USD';
                }
                if (res.dailyChange !== undefined) {
                    updates.dailyChange = res.dailyChange;
                }
                if (res.navDate) {
                    updates.navDate = res.navDate;
                }
                await this.assetService.updateAsset(asset.id, updates);
                this.ngZone.run(() => {
                    const sym = isUS ? '$' : '₹';
                    const formatted = isUS
                        ? res.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                        : res.price.toLocaleString('en-IN');
                    const navDateStr = res.navDate ? ` (NAV: ${res.navDate})` : '';
                    this.snackbar.show(`${asset.name} updated to ${sym}${formatted}${navDateStr}`, 'success');
                    this.cdr.markForCheck();
                });
            } else {
                this.ngZone.run(() => this.snackbar.show(`Could not fetch price for ${asset.name}`, 'error'));
            }
        } catch (err) {
            console.error('[Assets] Single asset refresh failed:', err);
            this.ngZone.run(() => this.snackbar.show('Refresh failed. Try again.', 'error'));
        } finally {
            this.refreshingAssetId.update(s => { const n = new Set(s); n.delete(asset.id!); return n; });
        }
    }

    // ─── Import ──────────────────────────────────
    openImport() {
        this.showImport.set(true);
    }

    onImportComplete(count: number) {
        void count;
        this.showImport.set(false);
    }
}

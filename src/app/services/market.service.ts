import { Injectable, signal, inject, computed } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { timer, firstValueFrom } from 'rxjs';
import { switchMap, shareReplay, map } from 'rxjs/operators';
import { toSignal } from '@angular/core/rxjs-interop';
import { AuthService } from './auth.service';
import { McpAuthService } from './mcp-auth.service';
import { MarketCalendarService } from './market-calendar.service';

export interface MarketIndex {
    name: string;
    price: number;
    change: number;
    changePercent: number;
}

export interface MarketMover {
    symbol: string;
    name: string;
    currentPrice: number;
    change: number;
    changePercent: number;
    volume: number;
}

const STOCK_UNIVERSE = [
    "RELIANCE", "TCS", "HDFCBANK", "ICICIBANK", "INFY", "BHARTIARTL", "SBIN", "LICI", "ITC", "HINDUNILVR",
    "LT", "BAJFINANCE", "ADANIENT", "HCLTECH", "MARUTI", "SUNPHARMA", "ADANIPORTS", "TITAN", "KOTAKBANK", "ONGC",
    "TATAMOTORS", "NTPC", "AXISBANK", "ULTRACEMCO", "ASIANPAINT", "COALINDIA", "BAJAJFINSV", "M&M", "ADANIPOWER", "JSWSTEEL"
];

@Injectable({ providedIn: 'root' })
export class MarketService {
    private http = inject(HttpClient);
    private authService = inject(AuthService);
    private mcpAuth = inject(McpAuthService);
    private calendar = inject(MarketCalendarService);

    private readonly PROXIES = [
        'https://api.allorigins.win/raw?url=',
    ];
    private lastData: any = null;
    isFetching = signal(false);

    private isMarketOpen(): boolean {
        const istTime = this.getISTTime();
        if (!this.calendar.isTradingDay(istTime)) return false;

        const currentTimeInMinutes = istTime.getHours() * 60 + istTime.getMinutes();
        const marketOpen = 9 * 60 + 15; // 9:15 AM
        const marketClose = 15 * 60 + 30; // 3:30 PM

        return currentTimeInMinutes >= marketOpen && currentTimeInMinutes <= marketClose;
    }

    private async fetchBackendSummary(): Promise<any | null> {
        const idToken = await this.authService.getIdToken();
        if (!idToken) return null;
        try {
            const headers = new HttpHeaders({ Authorization: `Bearer ${idToken}` });
            const res: any = await firstValueFrom(
                this.http.get(`${this.mcpAuth.serverBaseUrl}/api/market/india-summary`, { headers })
            );
            if (res && res.indexes && (res.indexes.nifty50?.lastPrice > 0 || res.topGainers?.length > 0)) {
                return res;
            }
        } catch {
            // Fall through to public fallback if backend unavailable
        }
        return null;
    }

    private async fetchFromYahoo(symbol: string): Promise<any> {
        // Yahoo Chart endpoint is much more lenient than Quote for keyless/proxy access
        const yahooHosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
        for (const host of yahooHosts) {
            const url = `https://${host}/v8/finance/chart/${symbol}?interval=1d&range=1d`;

            for (const proxy of this.PROXIES) {
                try {
                    const proxyUrl = `${proxy}${encodeURIComponent(url)}`;
                    const response: any = await firstValueFrom(this.http.get(proxyUrl));
                    const result0 = response?.chart?.result?.[0];
                    const meta = result0?.meta;
                    const price = Number(meta?.regularMarketPrice);
                    if (meta && Number.isFinite(price) && price > 0) {
                        const prevCloseRaw = Number(meta.previousClose ?? meta.chartPreviousClose);
                        const hasPrev = Number.isFinite(prevCloseRaw) && prevCloseRaw > 0;
                        const change = hasPrev ? price - prevCloseRaw : 0;
                        const changePercent = hasPrev ? (change / prevCloseRaw) * 100 : 0;
                        const rawVol = Number(meta.regularMarketVolume ?? result0?.indicators?.quote?.[0]?.volume?.[0] ?? 0);
                        return {
                            symbol: meta.symbol,
                            price,
                            prevClose: hasPrev ? prevCloseRaw : price,
                            change,
                            changePercent,
                            volume: Number.isFinite(rawVol) && rawVol > 0 ? rawVol : 0
                        };
                    }
                } catch (err) {
                    console.warn(`Proxy ${proxy} failed for ${symbol} on ${host}, trying next...`);
                }
            }
        }
        return null;
    }

    private async fetchFromNSE(): Promise<any> {
        // NSE API endpoint provided by user
        const url = 'https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%2050';

        for (const proxy of this.PROXIES) {
            try {
                const proxyUrl = `${proxy}${encodeURIComponent(url)}`;
                const response: any = await firstValueFrom(this.http.get(proxyUrl));

                if (response && response.data) {
                    const niftyData = response.data.find((d: any) => d.symbol === 'NIFTY 50');
                    const stocks = response.data.filter((d: any) => d.symbol !== 'NIFTY 50');
                    return {
                        nifty: niftyData ? {
                            price: niftyData.lastPrice,
                            change: niftyData.change,
                            changePerc: niftyData.pChange
                        } : null,
                        stocks: stocks.map((s: any) => ({
                            symbol: s.symbol,
                            name: s.symbol,
                            currentPrice: s.lastPrice,
                            change: s.change,
                            changePercent: s.pChange,
                            volume: s.totalTradedVolume
                        }))
                    };
                }
            } catch (err) {
                console.warn(`Proxy ${proxy} failed for NSE API, trying next...`);
            }
        }
        return null;
    }

    // Poll every 60s when market is open, every 5 min when closed; stops when unsubscribed
    marketSummary$ = timer(0, 60000).pipe(
        switchMap(async (tick) => {
            const isOpen = this.isMarketOpen();
            // When market is closed, only refetch every 5 min (every 5th tick at 60s)
            if (!isOpen && this.lastData && tick % 5 !== 0) {
                return { ...this.lastData, isClosed: true };
            }

            this.isFetching.set(true);

            // Tier 0: Authenticated Render Backend Summary Proxy
            const backendData = await this.fetchBackendSummary();
            if (backendData) {
                const res = { ...backendData, isClosed: !isOpen };
                this.lastData = res;
                this.isFetching.set(false);
                return res;
            }

            let nifty, sensex, processed;

            try {
                // Tier 1: Yahoo Finance
                const [yNifty, ySensex] = await Promise.all([
                    this.fetchFromYahoo('^NSEI'),
                    this.fetchFromYahoo('^BSESN')
                ]);

                const stockResults = await Promise.all(
                    STOCK_UNIVERSE.map(s => this.fetchFromYahoo(`${s}.NS`))
                );

                nifty = yNifty;
                sensex = ySensex;
                processed = stockResults.filter(q => q !== null).map(q => ({
                    symbol: q.symbol.replace('.NS', ''),
                    name: q.symbol.replace('.NS', ''),
                    currentPrice: q.price,
                    change: q.change,
                    changePercent: q.changePercent,
                    volume: q.volume
                }));
            } catch (e) {
                console.warn("Yahoo Finance Tier failed, falling back to NSE India API...");
            }

            // Tier 2 Fallback: NSE India API (If Yahoo failed or returned no data)
            if (!nifty || !processed || processed.length === 0) {
                const nseData = await this.fetchFromNSE();
                if (nseData) {
                    console.info("Successfully fetched fallback data from NSE India API");
                    if (!nifty) {
                        nifty = {
                            price: nseData.nifty?.price || 0,
                            change: nseData.nifty?.change || 0,
                            changePercent: nseData.nifty?.changePerc || 0
                        };
                    }
                    if (!processed || processed.length === 0) {
                        processed = nseData.stocks;
                    }
                }
            }

            const hasFreshData = Boolean(
                (nifty?.price && nifty.price > 0) ||
                (sensex?.price && sensex.price > 0) ||
                (processed && processed.length > 0)
            );
            if (!hasFreshData && this.lastData) {
                this.isFetching.set(false);
                return { ...this.lastData, isClosed: !isOpen, stale: true };
            }

            const result = {
                indexes: {
                    nifty50: {
                        lastPrice: nifty?.price || 0,
                        dayChange: nifty?.change || 0,
                        dayChangePerc: nifty?.changePercent || 0
                    },
                    sensex: {
                        lastPrice: sensex?.price || 0,
                        dayChange: sensex?.change || 0,
                        dayChangePerc: sensex?.changePercent || 0
                    }
                },
                topGainers: [...(processed || [])].sort((a, b) => b.changePercent - a.changePercent).slice(0, 10),
                topLosers: [...(processed || [])].sort((a, b) => a.changePercent - b.changePercent).slice(0, 10),
                highVolume: [...(processed || [])].sort((a, b) => b.volume - a.volume).slice(0, 10),
                timestamp: Date.now(),
                isClosed: !isOpen
            };

            if (hasFreshData) {
                this.lastData = result;
            }
            this.isFetching.set(false);
            return result;
        }),
        shareReplay({ bufferSize: 1, refCount: true })
    );

    // Individual signals derived from summary
    summary = toSignal(this.marketSummary$, { initialValue: null as any });

    indices = computed(() => {
        const sum = this.summary();
        if (!sum) return [];
        return [
            {
                name: 'Nifty 50',
                price: sum.indexes.nifty50.lastPrice,
                change: sum.indexes.nifty50.dayChange,
                changePercent: sum.indexes.nifty50.dayChangePerc
            },
            {
                name: 'Sensex',
                price: sum.indexes.sensex.lastPrice,
                change: sum.indexes.sensex.dayChange,
                changePercent: sum.indexes.sensex.dayChangePerc
            }
        ];
    });


    private getISTTime(): Date {
        const now = new Date();
        const istOffset = 5.5 * 60 * 60 * 1000;
        return new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + istOffset);
    }

    private getNextOpeningTime(): Date {
        const istTime = this.getISTTime();
        let nextOpen = new Date(istTime);
        nextOpen.setHours(9, 15, 0, 0);

        const currentTimeInMinutes = istTime.getHours() * 60 + istTime.getMinutes();
        const marketOpenMinutes = 9 * 60 + 15;

        // If it's already past 9:15 AM today, or it's weekend/holiday, find the next open trading day
        if (currentTimeInMinutes >= marketOpenMinutes || !this.calendar.isTradingDay(istTime)) {
            nextOpen.setDate(nextOpen.getDate() + 1);
            while (!this.calendar.isTradingDay(nextOpen)) {
                nextOpen.setDate(nextOpen.getDate() + 1);
            }
        }

        return nextOpen;
    }

    // Countdown signal
    private countdownInterval$ = timer(0, 1000).pipe(
        map(() => {
            if (this.isMarketOpen()) return null;
            
            const istTime = this.getISTTime();
            const nextOpen = this.getNextOpeningTime();
            const diff = nextOpen.getTime() - istTime.getTime();
            
            if (diff <= 0) return null;

            const hours = Math.floor(diff / (1000 * 60 * 60));
            const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
            const seconds = Math.floor((diff % (1000 * 60)) / 1000);

            return {
                hours: hours.toString().padStart(2, '0'),
                minutes: minutes.toString().padStart(2, '0'),
                seconds: seconds.toString().padStart(2, '0'),
                formatted: `${hours}h ${minutes}m ${seconds}s`
            };
        }),
        shareReplay({ bufferSize: 1, refCount: true })
    );

    timeUntilOpen = toSignal(this.countdownInterval$, { initialValue: null });

    getTopGainers() { return computed(() => this.summary()?.topGainers || []); }
    getTopLosers() { return computed(() => this.summary()?.topLosers || []); }
    getHighVolume() { return computed(() => this.summary()?.highVolume || []); }
    isMarketClosed = computed(() => this.summary()?.isClosed ?? false);
}

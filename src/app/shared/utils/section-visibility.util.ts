export type AppSectionId =
  | 'dashboard'
  | 'assets'
  | 'transactions'
  | 'sip'
  | 'goals'
  | 'analytics'
  | 'essentials'
  | 'emi'
  | 'market'
  | 'settings';

export interface AppSectionConfig {
  id: AppSectionId;
  label: string;
  mobileLabel: string;
  description: string;
  icon: string;
  route: string;
  locked?: boolean;
  defaultHidden?: boolean;
}

export const APP_SECTIONS: readonly AppSectionConfig[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    mobileLabel: 'Dashboard',
    description: 'Portfolio overview, net worth & insights',
    icon: 'dashboard',
    route: '/app/dashboard',
    locked: true,
  },
  {
    id: 'assets',
    label: 'Assets',
    mobileLabel: 'Assets',
    description: 'Stocks, mutual funds, bonds, FDs & bank/cash',
    icon: 'account_balance_wallet',
    route: '/app/assets',
  },
  {
    id: 'transactions',
    label: 'Transactions',
    mobileLabel: 'Transactions',
    description: 'Income, expense ledger & statement imports',
    icon: 'receipt_long',
    route: '/app/transactions',
  },
  {
    id: 'sip',
    label: 'SIP',
    mobileLabel: 'SIP',
    description: 'Recurring mutual fund auto-investment plans',
    icon: 'autorenew',
    route: '/app/sip',
  },
  {
    id: 'goals',
    label: 'Financial Goals',
    mobileLabel: 'Goals',
    description: 'Milestone tracking mapped to holdings & SIPs',
    icon: 'flag',
    route: '/app/goals',
  },
  {
    id: 'analytics',
    label: 'Analytics',
    mobileLabel: 'Analytics',
    description: 'Cashflow trajectory & custom chart builder',
    icon: 'analytics',
    route: '/app/analytics',
  },
  {
    id: 'essentials',
    label: 'Essentials',
    mobileLabel: 'Essentials',
    description: 'Emergency runway, insurance & FIRE readiness',
    icon: 'health_and_safety',
    route: '/app/essentials',
  },
  {
    id: 'emi',
    label: 'EMI & Loans',
    mobileLabel: 'EMI',
    description: 'Loan balances, schedules & payoff strategies',
    icon: 'credit_score',
    route: '/app/emi',
  },
  {
    id: 'market',
    label: 'Market Watch',
    mobileLabel: 'Market',
    description: 'Live NSE indices, gainers, losers & market status (optional)',
    icon: 'show_chart',
    route: '/app/market',
    defaultHidden: true,
  },
  {
    id: 'settings',
    label: 'Settings',
    mobileLabel: 'Settings',
    description: 'Account profile, reports, PIN & preferences',
    icon: 'settings',
    route: '/app/settings',
    locked: true,
  },
];

export type SectionVisibilityMap = Record<AppSectionId, boolean>;

export function createDefaultVisibilityMap(): SectionVisibilityMap {
  return {
    dashboard: true,
    assets: true,
    transactions: true,
    sip: true,
    goals: true,
    analytics: true,
    essentials: true,
    emi: true,
    market: false,
    settings: true,
  };
}

export function normalizeVisibilityMap(
  raw: Partial<Record<string, unknown>> | null | undefined
): SectionVisibilityMap {
  const base = createDefaultVisibilityMap();
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  for (const section of APP_SECTIONS) {
    if (section.locked) {
      base[section.id] = true;
    } else if (typeof raw[section.id] === 'boolean') {
      base[section.id] = raw[section.id] as boolean;
    }
  }
  return base;
}

const MOBILE_PRIMARY_PRIORITY: readonly AppSectionId[] = [
  'dashboard',
  'assets',
  'transactions',
  'analytics',
  'sip',
  'goals',
  'essentials',
  'emi',
];

/**
 * Picks up to 4 visible primary tabs for the mobile bottom bar and reports
 * whether any additional visible sections remain for the "More" drawer.
 */
export function selectMobileNavSections(map: SectionVisibilityMap): {
  primary: AppSectionConfig[];
  hasOverflow: boolean;
} {
  const byId = new Map<AppSectionId, AppSectionConfig>(
    APP_SECTIONS.map((s) => [s.id, s])
  );
  const visibleOrdered: AppSectionConfig[] = [];
  for (const id of MOBILE_PRIMARY_PRIORITY) {
    if (map[id]) {
      const cfg = byId.get(id);
      if (cfg) visibleOrdered.push(cfg);
    }
  }
  const primary = visibleOrdered.slice(0, 4);
  const settingsVisible = map.settings !== false;
  const hasOverflow = visibleOrdered.length > 4 || settingsVisible;
  return { primary, hasOverflow };
}

import { Injectable, inject, signal, computed, effect } from '@angular/core';
import { PinSecurityService } from './pin-security.service';
import { Firestore, writeBatch } from '@angular/fire/firestore';
import { Auth, user } from '@angular/fire/auth';
import { toSignal } from '@angular/core/rxjs-interop';
import { collection, doc, setDoc, deleteDoc, getDocs } from 'firebase/firestore';
import {
  Loan,
  AmortizationScheduleEntry,
  LoanSummaryMetrics,
  EmiPrepayment,
  FoirMetrics,
  TaxDeductionSummary,
  TaxRegime,
  PayoffStrategyItem,
  MonthlyTimelineItem,
} from '../models/emi.models';

const STORAGE_KEY = 'finance_tracker_emi_loans_v1';

@Injectable({
  providedIn: 'root',
})
export class EmiService {
  private firestore = inject(Firestore, { optional: true });
  private auth = inject(Auth, { optional: true });
  private pinSecurity = inject(PinSecurityService, { optional: true });
  private currentUser = this.auth ? toSignal(user(this.auth)) : signal(null);

  readonly loans = signal<Loan[]>([]);
  readonly loading = signal<boolean>(false);

  constructor() {
    effect(() => {
      const currentUser = this.currentUser();
      const locked = this.pinSecurity?.isLocked();
      if (currentUser && !locked) {
        this.loadLoans();
      } else {
        this.loans.set([]);
        this.monthlyIncome.set(0);
      }
    });
  }

  // ── Summary Metrics ──
  readonly summaryMetrics = computed<LoanSummaryMetrics>(() => {
    const list = this.loans();
    const active = list.filter((l) => l.status === 'Active');

    let totalMonthlyEmi = 0;
    let totalOutstandingBalance = 0;
    let totalOriginalPrincipal = 0;
    let totalInterestPayable = 0;
    let totalInterestPaid = 0;
    let totalAmountPayable = 0;
    let totalPaidSoFar = 0;

    const today = new Date();
    let closestUpcoming: {
      loanName: string;
      lender: string;
      amount: number;
      dueDateStr: string;
      daysRemaining: number;
    } | undefined;
    let minDaysRemaining = Infinity;

    for (const l of list) {
      const schedule = this.generateAmortizationSchedule(l);
      const originalTotalInterest = schedule.reduce((sum, s) => sum + s.interest, 0);
      const paidRows = schedule.filter((s) => s.isPaid);
      const interestPaid = paidRows.reduce((sum, s) => sum + s.interest, 0);
      const month0Prepay = (l.prepayments || [])
        .filter((p) => this.resolvePrepaymentMonth(l, p) === 0)
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
      const outstanding =
        paidRows.length > 0
          ? paidRows[paidRows.length - 1].endingBalance
          : Math.max(0, l.principalAmount - month0Prepay);
      const principalPaid = Math.max(0, l.principalAmount - outstanding);

      totalOriginalPrincipal += l.principalAmount;
      totalInterestPayable += originalTotalInterest;
      totalInterestPaid += interestPaid;
      totalAmountPayable += l.principalAmount + originalTotalInterest;
      totalPaidSoFar += principalPaid + interestPaid;

      if (l.status === 'Active') {
        totalMonthlyEmi += l.emiAmount;
        totalOutstandingBalance += outstanding;

        // Determine next upcoming due date
        const dueDay = Math.min(l.dueDay || 5, 28);
        const thisMonthDue = new Date(today.getFullYear(), today.getMonth(), dueDay);
        let targetDueDate = thisMonthDue;
        if (today.getDate() > dueDay) {
          targetDueDate = new Date(today.getFullYear(), today.getMonth() + 1, dueDay);
        }
        const diffMs = targetDueDate.getTime() - today.getTime();
        const daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

        if (daysRemaining >= 0 && daysRemaining < minDaysRemaining) {
          minDaysRemaining = daysRemaining;
          closestUpcoming = {
            loanName: l.name,
            lender: l.lender,
            amount: l.emiAmount,
            dueDateStr: targetDueDate.toLocaleDateString('en-IN', {
              day: '2-digit',
              month: 'short',
              year: 'numeric',
            }),
            daysRemaining,
          };
        }
      }
    }

    const overallProgressPct =
      totalAmountPayable > 0 ? Math.min(100, (totalPaidSoFar / totalAmountPayable) * 100) : 0;

    return {
      totalActiveLoans: active.length,
      totalMonthlyEmi: Math.round(totalMonthlyEmi),
      totalOutstandingBalance: Math.round(totalOutstandingBalance),
      totalOriginalPrincipal: Math.round(totalOriginalPrincipal),
      totalInterestPayable: Math.round(totalInterestPayable),
      totalInterestPaid: Math.round(totalInterestPaid),
      totalAmountPayable: Math.round(totalAmountPayable),
      totalPaidSoFar: Math.round(totalPaidSoFar),
      overallProgressPct: Math.round(overallProgressPct * 10) / 10,
      nextUpcomingEmi: closestUpcoming,
    };
  });

  private getStorageKey(base: string, uid?: string | null): string | null {
    const resolvedUid = uid ?? this.auth?.currentUser?.uid;
    return resolvedUid ? `${base}_${resolvedUid}` : null;
  }

  readonly monthlyIncome = signal<number>(0);

  private loadMonthlyIncome(): number {
    try {
      const flagKey = this.getStorageKey('finance_tracker_user_income_set');
      const valKey = this.getStorageKey('finance_tracker_user_monthly_income');
      if (!flagKey || !valKey) return 0;
      const isSet = localStorage.getItem(flagKey);
      if (isSet === 'true') {
        const saved = localStorage.getItem(valKey);
        if (saved) {
          const n = parseFloat(saved);
          if (!isNaN(n) && n > 0) return n;
        }
      }
    } catch {}
    return 0; // Not configured by default
  }

  setMonthlyIncome(income: number) {
    if (income <= 0) {
      this.clearMonthlyIncome();
      return;
    }
    this.monthlyIncome.set(income);
    try {
      const flagKey = this.getStorageKey('finance_tracker_user_income_set');
      const valKey = this.getStorageKey('finance_tracker_user_monthly_income');
      if (flagKey && valKey) {
        localStorage.setItem(flagKey, 'true');
        localStorage.setItem(valKey, income.toString());
      }
    } catch {}
  }

  clearMonthlyIncome() {
    this.monthlyIncome.set(0);
    try {
      const flagKey = this.getStorageKey('finance_tracker_user_income_set');
      const valKey = this.getStorageKey('finance_tracker_user_monthly_income');
      if (flagKey) localStorage.removeItem(flagKey);
      if (valKey) localStorage.removeItem(valKey);
    } catch {}
  }

  readonly foirMetrics = computed<FoirMetrics>(() => {
    const income = this.monthlyIncome();
    const totalEmi = this.summaryMetrics().totalMonthlyEmi;
    const isConfigured = income > 0;

    if (!isConfigured) {
      return {
        monthlyIncome: 0,
        isConfigured: false,
        totalEmi,
        foirPct: 0,
        status: 'not_set',
        statusLabel: 'Income Not Configured',
        maxRecommendedEmi: 0,
        remainingBorrowingCapacity: 0,
      };
    }

    const foirPct = Math.round((totalEmi / income) * 1000) / 10;
    let status: 'healthy' | 'moderate' | 'risky' = 'healthy';
    let statusLabel = 'Safe & Healthy (< 35% FOIR)';
    if (foirPct > 50) {
      status = 'risky';
      statusLabel = 'High Debt Burden (> 50% FOIR)';
    } else if (foirPct >= 35) {
      status = 'moderate';
      statusLabel = 'Moderate Exposure (35 - 50% FOIR)';
    }

    const maxRecommendedEmi = Math.round(income * 0.4);
    const remainingBorrowingCapacity = Math.max(0, maxRecommendedEmi - totalEmi);

    return {
      monthlyIncome: income,
      isConfigured: true,
      totalEmi,
      foirPct,
      status,
      statusLabel,
      maxRecommendedEmi,
      remainingBorrowingCapacity,
    };
  });

  // ── Indian Income Tax Regime & Slab Configuration ──
  readonly taxRegime = signal<TaxRegime>(this.loadTaxRegime());
  readonly taxSlabRate = signal<number>(this.loadTaxSlabRate());

  private loadTaxRegime(): TaxRegime {
    try {
      const key = this.getStorageKey('finance_tracker_tax_regime');
      const saved = key ? localStorage.getItem(key) : null;
      if (saved === 'new' || saved === 'old') return saved;
    } catch {}
    return 'old'; // Default to old regime to showcase available deductions
  }

  setTaxRegime(regime: TaxRegime): void {
    this.taxRegime.set(regime);
    try {
      const key = this.getStorageKey('finance_tracker_tax_regime');
      if (key) localStorage.setItem(key, regime);
    } catch {}
  }

  private loadTaxSlabRate(): number {
    try {
      const key = this.getStorageKey('finance_tracker_tax_slab_rate');
      const saved = key ? localStorage.getItem(key) : null;
      if (saved) {
        const n = parseFloat(saved);
        if (!isNaN(n) && (n === 0.1 || n === 0.2 || n === 0.3)) return n;
      }
    } catch {}
    return 0.3; // Default 30% slab rate
  }

  setTaxSlabRate(rate: number): void {
    this.taxSlabRate.set(rate);
    try {
      const key = this.getStorageKey('finance_tracker_tax_slab_rate');
      if (key) localStorage.setItem(key, rate.toString());
    } catch {}
  }

  // ── Tax Deduction Projection (Sec 24b, 80C, 80E) ──
  readonly taxDeductionSummary = computed<TaxDeductionSummary>(() => {
    const list = this.loans().filter((l) => l.status === 'Active');
    const regime = this.taxRegime();
    const slabRate = this.taxSlabRate();

    let sec24bInterestRaw = 0;
    let sec80cPrincipalRaw = 0;
    let sec80eInterestRaw = 0;
    let eligibleLoansCount = 0;

    for (const l of list) {
      if (l.loanType === 'Home') {
        eligibleLoansCount++;
        const schedule = this.generateAmortizationSchedule(l);
        const next12 = schedule.filter((s) => !s.isPaid).slice(0, 12);
        sec24bInterestRaw += next12.reduce((acc, s) => acc + s.interest, 0);
        sec80cPrincipalRaw += next12.reduce((acc, s) => acc + s.principal, 0);
      } else if (l.loanType === 'Education') {
        eligibleLoansCount++;
        const schedule = this.generateAmortizationSchedule(l);
        const next12 = schedule.filter((s) => !s.isPaid).slice(0, 12);
        sec80eInterestRaw += next12.reduce((acc, s) => acc + s.interest, 0);
      }
    }

    // Potential Old Regime Deductions
    const potential24b = Math.min(200000, Math.round(sec24bInterestRaw));
    const potential80c = Math.min(150000, Math.round(sec80cPrincipalRaw));
    const potential80e = Math.round(sec80eInterestRaw);
    const potentialOldRegimeDeduction = potential24b + potential80c + potential80e;
    const potentialOldRegimeTaxSaved = Math.round(potentialOldRegimeDeduction * slabRate);

    // If New Tax Regime (Section 115BAC), deductions under 24b (self-occupied), 80C, and 80E are ₹0
    const isOld = regime === 'old';
    const sec24bInterest = isOld ? potential24b : 0;
    const sec80cPrincipal = isOld ? potential80c : 0;
    const sec80eInterest = isOld ? potential80e : 0;
    const totalEligibleDeduction = isOld ? potentialOldRegimeDeduction : 0;
    const estimatedTaxSaved = isOld ? potentialOldRegimeTaxSaved : 0;

    return {
      regime,
      taxSlabRate: slabRate,
      sec24bInterest,
      sec80cPrincipal,
      sec80eInterest,
      totalEligibleDeduction,
      estimatedTaxSaved,
      potentialOldRegimeDeduction,
      potentialOldRegimeTaxSaved,
      eligibleLoansCount,
    };
  });

  // ── Monthly Payment Timeline Schedule ──
  readonly monthlyTimeline = computed<MonthlyTimelineItem[]>(() => {
    const list = this.loans().filter((l) => l.status === 'Active');
    const today = new Date();
    const currentMonthPrefix = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;

    const currentDay = today.getDate();

    const items: MonthlyTimelineItem[] = list.map((l) => {
      const dueDay = Math.min(l.dueDay || 5, 28);
      const isPaidThisMonth = !!(l.lastPaymentDate && l.lastPaymentDate.startsWith(currentMonthPrefix));

      let status: 'paid' | 'due_today' | 'due_soon' | 'upcoming' | 'overdue' = 'upcoming';
      let daysRemaining = 0;
      let targetDueDate = new Date(today.getFullYear(), today.getMonth(), dueDay);

      if (isPaidThisMonth) {
        status = 'paid';
        targetDueDate = new Date(today.getFullYear(), today.getMonth() + 1, dueDay);
        daysRemaining = Math.max(0, Math.ceil((targetDueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)));
      } else if (currentDay === dueDay) {
        status = 'due_today';
        daysRemaining = 0;
      } else if (currentDay > dueDay) {
        status = 'overdue';
        daysRemaining = currentDay - dueDay;
      } else {
        daysRemaining = dueDay - currentDay;
        status = daysRemaining <= 5 ? 'due_soon' : 'upcoming';
      }

      const dueDateStr = targetDueDate.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
      });

      return {
        loan: l,
        dueDay,
        dueDateStr,
        amount: l.emiAmount,
        isPaidThisMonth,
        daysRemaining,
        status,
      };
    });

    return items.sort((a, b) => a.dueDay - b.dueDay);
  });

  // ── Payoff Strategy Generator (Avalanche & Snowball) ──
  getPayoffStrategy(method: 'avalanche' | 'snowball'): PayoffStrategyItem[] {
    const active = this.loans().filter((l) => l.status === 'Active');
    const items = active.map((loan) => {
      const schedule = this.generateAmortizationSchedule(loan);
      const paid = schedule.filter((s) => s.isPaid);
      const outstanding = paid.length > 0 ? paid[paid.length - 1].endingBalance : loan.principalAmount;
      return {
        loan,
        rank: 1,
        outstandingBalance: Math.round(outstanding),
        interestRate: loan.interestRate,
        monthlyEmi: loan.emiAmount,
        strategyReason: '',
      };
    });

    if (method === 'avalanche') {
      items.sort((a, b) => b.interestRate - a.interestRate);
      items.forEach((item, idx) => {
        item.rank = idx + 1;
        item.strategyReason = idx === 0
          ? `Highest interest rate (${item.interestRate}% p.a.) — paying extra here saves the most money in interest!`
          : `Interest rate: ${item.interestRate}% p.a.`;
      });
    } else {
      items.sort((a, b) => a.outstandingBalance - b.outstandingBalance);
      items.forEach((item, idx) => {
        item.rank = idx + 1;
        item.strategyReason = idx === 0
          ? `Smallest balance (₹${item.outstandingBalance.toLocaleString('en-IN')}) — eliminate this first for immediate cash-flow freedom!`
          : `Outstanding: ₹${item.outstandingBalance.toLocaleString('en-IN')}`;
      });
    }

    return items;
  }

  // ── Mathematical EMI Calculator ──
  calculateEmi(principal: number, annualInterestRate: number, tenureMonths: number): number {
    if (principal <= 0 || tenureMonths <= 0) return 0;
    if (annualInterestRate <= 0) {
      // 0% / No-Cost EMI
      return Math.round((principal / tenureMonths) * 100) / 100;
    }
    const monthlyRate = annualInterestRate / (12 * 100);
    const compound = Math.pow(1 + monthlyRate, tenureMonths);
    const emi = (principal * monthlyRate * compound) / (compound - 1);
    return Math.round(emi * 100) / 100;
  }

  private resolvePrepaymentMonth(loan: Loan, prepayment: EmiPrepayment): number {
    if (
      typeof prepayment.appliedAfterMonth === 'number' &&
      Number.isFinite(prepayment.appliedAfterMonth)
    ) {
      return Math.max(0, Math.min(loan.tenureMonths, Math.floor(prepayment.appliedAfterMonth)));
    }
    if (prepayment.date && loan.startDate) {
      const prepDate = new Date(prepayment.date);
      const start = new Date(loan.startDate);
      if (!isNaN(prepDate.getTime()) && !isNaN(start.getTime())) {
        const diff =
          (prepDate.getFullYear() - start.getFullYear()) * 12 +
          (prepDate.getMonth() - start.getMonth()) +
          (prepDate.getDate() >= (loan.dueDay || 5) ? 1 : 0);
        return Math.max(0, Math.min(loan.paidEmis || 0, diff));
      }
    }
    return Math.max(0, Math.min(loan.tenureMonths, loan.paidEmis || 0));
  }

  private getCurrentLoanOutstanding(loan: Loan, schedule?: AmortizationScheduleEntry[]): number {
    const sched = schedule ?? this.generateAmortizationSchedule(loan);
    const paidRows = sched.filter((s) => s.isPaid);
    if (paidRows.length > 0) {
      return paidRows[paidRows.length - 1].endingBalance;
    }
    const month0Prepay = (loan.prepayments || [])
      .filter((p) => this.resolvePrepaymentMonth(loan, p) === 0)
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    return Math.max(0, loan.principalAmount - month0Prepay);
  }

  // ── Amortization Schedule Generation ──
  generateAmortizationSchedule(loan: Loan): AmortizationScheduleEntry[] {
    const schedule: AmortizationScheduleEntry[] = [];
    const monthlyRate = loan.interestRate > 0 ? loan.interestRate / (12 * 100) : 0;
    const prepayments = loan.prepayments || [];

    const prepayByMonth = new Map<number, number>();
    let firstReduceEmiMonth = Infinity;
    let reduceEmiHistoricalEmi: number | null = null;

    for (const prep of prepayments) {
      const m = this.resolvePrepaymentMonth(loan, prep);
      prepayByMonth.set(m, (prepayByMonth.get(m) || 0) + (Number(prep.amount) || 0));
      if (prep.type === 'reduce_emi' && m < firstReduceEmiMonth) {
        firstReduceEmiMonth = m;
        reduceEmiHistoricalEmi =
          prep.previousEmi && prep.previousEmi > 0
            ? prep.previousEmi
            : this.calculateEmi(loan.principalAmount, loan.interestRate, loan.tenureMonths);
      }
    }

    let balance = Math.max(0, loan.principalAmount - (prepayByMonth.get(0) || 0));
    const startDate = loan.startDate ? new Date(loan.startDate) : new Date();

    for (let i = 1; i <= loan.tenureMonths; i++) {
      if (balance <= 0) break;

      const emiForMonth =
        reduceEmiHistoricalEmi !== null && i <= firstReduceEmiMonth
          ? reduceEmiHistoricalEmi
          : loan.emiAmount;

      const interest = monthlyRate > 0 ? Math.round(balance * monthlyRate * 100) / 100 : 0;
      let principal = Math.round(Math.max(0, emiForMonth - interest) * 100) / 100;

      if (principal > balance || i === loan.tenureMonths) {
        principal = balance;
      }

      const monthPrepay = prepayByMonth.get(i) || 0;
      const endingBalance = Math.max(
        0,
        Math.round((balance - principal - monthPrepay) * 100) / 100
      );

      const entryDate = new Date(startDate.getFullYear(), startDate.getMonth() + (i - 1), loan.dueDay || 5);
      const dateStr = entryDate.toLocaleDateString('en-IN', {
        month: 'short',
        year: 'numeric',
      });

      schedule.push({
        monthIndex: i,
        dateStr,
        beginningBalance: balance,
        emi: Math.round((principal + interest) * 100) / 100,
        principal,
        interest,
        endingBalance,
        isPaid: i <= loan.paidEmis,
      });

      balance = endingBalance;
    }

    return schedule;
  }

  // ── Prepayment Simulation ──
  simulatePrepayment(
    loan: Loan,
    extraAmount: number,
    option: 'reduce_tenure' | 'reduce_emi'
  ): {
    newEmi: number;
    newTenureMonths: number;
    interestSaved: number;
    monthsSaved: number;
  } {
    const remainingTenure = Math.max(1, loan.tenureMonths - loan.paidEmis);
    if (extraAmount <= 0) {
      return {
        newEmi: loan.emiAmount,
        newTenureMonths: remainingTenure,
        interestSaved: 0,
        monthsSaved: 0,
      };
    }

    const currentSchedule = this.generateAmortizationSchedule(loan);
    const currentOutstanding = this.getCurrentLoanOutstanding(loan, currentSchedule);
    const remainingOldInterest = currentSchedule.filter((s) => !s.isPaid).reduce((s, c) => s + c.interest, 0);

    const effectivePrincipal = Math.max(0, currentOutstanding - extraAmount);
    const monthlyRate = loan.interestRate > 0 ? loan.interestRate / (12 * 100) : 0;

    if (effectivePrincipal <= 0) {
      return {
        newEmi: 0,
        newTenureMonths: 0,
        interestSaved: Math.max(0, Math.round(remainingOldInterest)),
        monthsSaved: remainingTenure,
      };
    }

    if (option === 'reduce_emi') {
      const newEmi = this.calculateEmi(effectivePrincipal, loan.interestRate, remainingTenure);
      let newTotalInterest = 0;
      let bal = effectivePrincipal;
      for (let i = 0; i < remainingTenure; i++) {
        if (bal <= 0) break;
        const int = bal * monthlyRate;
        const princ = Math.min(bal, Math.max(0, newEmi - int));
        newTotalInterest += int;
        bal = Math.max(0, bal - princ);
      }
      return {
        newEmi,
        newTenureMonths: remainingTenure,
        interestSaved: Math.max(0, Math.round(remainingOldInterest - newTotalInterest)),
        monthsSaved: 0,
      };
    } else {
      // Reduce tenure: keep same EMI, guarding against negative amortization
      let bal = effectivePrincipal;
      let newMonths = 0;
      let newTotalInterest = 0;
      const maxGuard = remainingTenure * 2;
      while (bal > 0.01 && newMonths < maxGuard) {
        const int = bal * monthlyRate;
        if (loan.emiAmount <= int) {
          // EMI does not cover monthly interest (negative amortization); cannot compute finite payoff
          return {
            newEmi: loan.emiAmount,
            newTenureMonths: remainingTenure,
            interestSaved: 0,
            monthsSaved: 0,
          };
        }
        newMonths++;
        const princ = Math.min(bal, loan.emiAmount - int);
        newTotalInterest += int;
        bal = Math.max(0, bal - princ);
      }

      return {
        newEmi: loan.emiAmount,
        newTenureMonths: newMonths,
        interestSaved: Math.max(0, Math.round(remainingOldInterest - newTotalInterest)),
        monthsSaved: Math.max(0, remainingTenure - newMonths),
      };
    }
  }

  /** Simulates adding a recurring extra monthly payment toward principal alongside regular EMI. */
  simulateExtraMonthlyPayment(
    loan: Loan,
    extraPerMonth: number
  ): {
    newEmi: number;
    newTenureMonths: number;
    interestSaved: number;
    monthsSaved: number;
  } {
    const remainingTenure = Math.max(1, loan.tenureMonths - loan.paidEmis);
    if (extraPerMonth <= 0) {
      return {
        newEmi: loan.emiAmount,
        newTenureMonths: remainingTenure,
        interestSaved: 0,
        monthsSaved: 0,
      };
    }

    const currentSchedule = this.generateAmortizationSchedule(loan);
    let bal = this.getCurrentLoanOutstanding(loan, currentSchedule);
    const remainingOldInterest = currentSchedule.filter((s) => !s.isPaid).reduce((s, c) => s + c.interest, 0);
    const monthlyRate = loan.interestRate > 0 ? loan.interestRate / (12 * 100) : 0;
    const boostedPayment = loan.emiAmount + extraPerMonth;

    let newMonths = 0;
    let newTotalInterest = 0;
    const maxGuard = remainingTenure * 2;
    while (bal > 0.01 && newMonths < maxGuard) {
      const int = bal * monthlyRate;
      if (boostedPayment <= int) {
        return {
          newEmi: boostedPayment,
          newTenureMonths: remainingTenure,
          interestSaved: 0,
          monthsSaved: 0,
        };
      }
      newMonths++;
      const princ = Math.min(bal, boostedPayment - int);
      newTotalInterest += int;
      bal = Math.max(0, bal - princ);
    }

    return {
      newEmi: boostedPayment,
      newTenureMonths: newMonths,
      interestSaved: Math.max(0, Math.round(remainingOldInterest - newTotalInterest)),
      monthsSaved: Math.max(0, remainingTenure - newMonths),
    };
  }

  // ── CRUD Operations ──
  async addLoan(data: Omit<Loan, 'id' | 'createdAt' | 'updatedAt'>): Promise<Loan> {
    const calculatedEmi = data.emiAmount || this.calculateEmi(data.principalAmount, data.interestRate, data.tenureMonths);
    const newLoan: Loan = {
      ...data,
      id: 'loan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      emiAmount: calculatedEmi,
      paidEmis: Math.min(data.paidEmis || 0, data.tenureMonths),
      status: data.paidEmis >= data.tenureMonths ? 'Closed' : data.status || 'Active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const updated = [newLoan, ...this.loans()];
    await this.saveLoans(updated);
    return newLoan;
  }

  async updateLoan(id: string, updates: Partial<Loan>): Promise<void> {
    const list = this.loans();
    const idx = list.findIndex((l) => l.id === id);
    if (idx === -1) return;

    const existing = list[idx];
    const principal = updates.principalAmount ?? existing.principalAmount;
    const rate = updates.interestRate ?? existing.interestRate;
    const tenure = updates.tenureMonths ?? existing.tenureMonths;
    const emi = updates.emiAmount ?? this.calculateEmi(principal, rate, tenure);
    const paid = updates.paidEmis ?? existing.paidEmis;

    const updatedLoan: Loan = {
      ...existing,
      ...updates,
      principalAmount: principal,
      interestRate: rate,
      tenureMonths: tenure,
      emiAmount: emi,
      paidEmis: Math.min(paid, tenure),
      status: paid >= tenure ? 'Closed' : updates.status || existing.status,
      updatedAt: new Date().toISOString(),
    };

    const newList = [...list];
    newList[idx] = updatedLoan;
    await this.saveLoans(newList);
  }

  async deleteLoan(id: string): Promise<void> {
    const filtered = this.loans().filter((l) => l.id !== id);
    await this.saveLoans(filtered);

    const uid = this.auth?.currentUser?.uid;
    if (uid && this.firestore) {
      try {
        const ref = doc(this.firestore, `users/${uid}/loans/${id}`);
        await deleteDoc(ref);
      } catch (err) {
        console.warn('Could not delete loan from Firestore:', err);
      }
    }
  }

  async recordEmiPayment(id: string): Promise<void> {
    const loan = this.loans().find((l) => l.id === id);
    if (!loan) return;

    const nextPaid = loan.paidEmis + 1;
    await this.updateLoan(id, {
      paidEmis: nextPaid,
      lastPaymentDate: new Date().toISOString(),
      status: nextPaid >= loan.tenureMonths ? 'Closed' : 'Active',
    });
  }

  async forecloseLoan(id: string): Promise<void> {
    const loan = this.loans().find((l) => l.id === id);
    if (!loan) return;

    await this.updateLoan(id, {
      status: 'Foreclosed',
      paidEmis: loan.tenureMonths,
      foreclosedAt: new Date().toISOString(),
      lastPaymentDate: new Date().toISOString(),
    });
  }

  async undoEmiPayment(id: string): Promise<void> {
    const loan = this.loans().find((l) => l.id === id);
    if (!loan || loan.paidEmis <= 0) return;

    const prevPaid = loan.paidEmis - 1;
    await this.updateLoan(id, {
      paidEmis: prevPaid,
      status: 'Active',
    });
  }

  async addPrepayment(
    id: string,
    prepayment: Omit<EmiPrepayment, 'id'>
  ): Promise<void> {
    const loan = this.loans().find((l) => l.id === id);
    if (!loan) return;

    const currentPrepayments = loan.prepayments || [];
    const sim = this.simulatePrepayment(loan, prepayment.amount, prepayment.type);
    const prepayId = 'prep_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const record: EmiPrepayment = {
      ...prepayment,
      id: prepayId,
      appliedAfterMonth: prepayment.appliedAfterMonth ?? loan.paidEmis,
      previousEmi: prepayment.previousEmi ?? loan.emiAmount,
      newEmi: prepayment.type === 'reduce_emi' ? sim.newEmi : loan.emiAmount,
    };

    const updates: Partial<Loan> = {
      prepayments: [...currentPrepayments, record],
    };

    if (prepayment.type === 'reduce_tenure') {
      updates.tenureMonths = loan.paidEmis + sim.newTenureMonths;
    } else {
      updates.emiAmount = sim.newEmi;
    }

    await this.updateLoan(id, updates);
  }

  // ── Persistence & Data Loading ──
  private async loadLoans() {
    const uid = this.auth?.currentUser?.uid;
    if (!uid || this.pinSecurity?.isLocked()) {
      this.loans.set([]);
      this.monthlyIncome.set(0);
      return;
    }
    this.monthlyIncome.set(this.loadMonthlyIncome());
    this.loading.set(true);
    const uidStorageKey = this.getStorageKey(STORAGE_KEY, uid);

    try {
      if (uid && this.firestore) {
        try {
          const col = collection(this.firestore, `users/${uid}/loans`);
          const snap = await getDocs(col);
          const sampleDocs = snap.docs.filter(
            (d) => d.id.startsWith('loan_sample_') || d.id.includes('sample')
          );
          sampleDocs.forEach((d) => deleteDoc(d.ref).catch(() => {}));

          const remoteLoans: Loan[] = [];
          snap.forEach((d) => {
            if (!d.id.startsWith('loan_sample_') && !d.id.includes('sample')) {
              remoteLoans.push({ id: d.id, ...(d.data() as any) });
            }
          });
          this.loans.set(remoteLoans);
          if (uidStorageKey) {
            try {
              localStorage.setItem(uidStorageKey, JSON.stringify(remoteLoans));
            } catch {}
          }
          return;
        } catch (e) {
          console.warn('Firestore loan sync fallback to uid cache:', e);
        }
      }

      if (uidStorageKey) {
        const raw = localStorage.getItem(uidStorageKey);
        if (raw) {
          const parsed: Loan[] = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const cleaned = parsed.filter(
              (l) => l && l.id && !l.id.startsWith('loan_sample_') && !l.id.includes('sample')
            );
            this.loans.set(cleaned);
          }
        }
      }
    } catch (e) {
      console.warn('Failed to read loans from storage:', e);
    } finally {
      this.loading.set(false);
    }
  }

  private async saveLoans(list: Loan[]) {
    this.loans.set(list);
    const uid = this.auth?.currentUser?.uid;
    const uidStorageKey = this.getStorageKey(STORAGE_KEY, uid);
    if (uidStorageKey) {
      try {
        localStorage.setItem(uidStorageKey, JSON.stringify(list));
      } catch (e) {
        console.error('Failed to save loans to localStorage:', e);
      }
    }

    if (uid && this.firestore) {
      try {
        for (const l of list) {
          const ref = doc(this.firestore, `users/${uid}/loans/${l.id}`);
          await setDoc(ref, l, { merge: true });
        }
      } catch (err) {
        console.warn('Could not sync loans to Firestore:', err);
      }
    }
  }

  exportJson(): string {
    return JSON.stringify(this.loans(), null, 2);
  }

  async importJson(jsonStr: string): Promise<boolean> {
    try {
      const parsed = JSON.parse(jsonStr);
      if (Array.isArray(parsed)) {
        await this.saveLoans(parsed);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async clearAllLoans(): Promise<void> {
    const existingIds = this.loans().map((l) => l.id).filter(Boolean);
    this.loans.set([]);

    const uid = this.auth?.currentUser?.uid;
    const uidStorageKey = this.getStorageKey(STORAGE_KEY, uid);
    if (uidStorageKey) {
      try {
        localStorage.removeItem(uidStorageKey);
      } catch {}
    }

    if (uid && this.firestore) {
      try {
        const colRef = collection(this.firestore, `users/${uid}/loans`);
        const snap = await getDocs(colRef);
        const idsToDelete = new Set<string>(existingIds);
        snap.docs.forEach((d) => idsToDelete.add(d.id));
        const allIds = Array.from(idsToDelete);
        const CHUNK_SIZE = 500;
        for (let i = 0; i < allIds.length; i += CHUNK_SIZE) {
          const batch = writeBatch(this.firestore);
          for (const id of allIds.slice(i, i + CHUNK_SIZE)) {
            batch.delete(doc(this.firestore, `users/${uid}/loans/${id}`));
          }
          await batch.commit();
        }
      } catch (err) {
        console.warn('Could not delete all loans from Firestore:', err);
      }
    }
  }
}

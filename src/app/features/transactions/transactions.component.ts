import { Component, inject, signal, computed, ChangeDetectionStrategy, HostListener } from '@angular/core';
import { CommonModule, DatePipe, CurrencyPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TransactionService } from '../../services/transaction.service';
import { SnackbarService } from '../../services/snackbar.service';
import { Transaction, TransactionType, TRANSACTION_CATEGORIES } from '../../models/finance.models';
import { parseDateSafe, toLocalDateKey } from '../../shared/utils/date.util';
import { toSignal } from '@angular/core/rxjs-interop';
import { ImportTransactionsComponent } from './import-transactions/import-transactions.component';
import { ConfirmDeleteModalComponent } from '../../shared/confirm-delete-modal/confirm-delete-modal.component';
import {
    CustomSelectDirective,
    EmptyStateComponent,
    PageControlBarComponent,
    HeroSummaryCardComponent,
    HeroMetricItem,
    FloatingMenuTriggerDirective,
} from '../../shared/ui';

export interface MonthFilterOption {
    key: string;
    label: string;
    count: number;
}

@Component({
    selector: 'app-transactions',
    standalone: true,
    imports: [
        CommonModule,
        FormsModule,
        DatePipe,
        CurrencyPipe,
        ImportTransactionsComponent,
        CustomSelectDirective,
        EmptyStateComponent,
        PageControlBarComponent,
        HeroSummaryCardComponent,
        FloatingMenuTriggerDirective,
        ConfirmDeleteModalComponent,
    ],
    templateUrl: './transactions.component.html',
    styleUrl: './transactions.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TransactionsComponent {
    private txService = inject(TransactionService);
    private snackbar = inject(SnackbarService);

    all = toSignal(this.txService.getTransactions(), { initialValue: [] });
    showModal = signal(false);
    showImport = signal(false);
    editingId = signal<string | null>(null);
    saving = signal(false);

    // Filter state
    filterType = signal<string>('All');
    filterCategory = signal<string>('All');
    filterMonth = signal<string>('all'); // 'all' | 'this_month' | 'last_month' | 'YYYY-MM' | 'custom'
    searchQuery = signal('');
    fromDate = signal<string>('');
    toDate = signal<string>('');
    showCustomDates = signal(false);

    // Privacy mask state
    hideAmounts = signal<boolean>(this.readHideAmountsPref());

    // Multi-select state
    selectMode = signal(false);
    selectedIds = signal<Set<string>>(new Set());
    selectedCount = computed(() => this.selectedIds().size);
    deleting = signal(false);
    showDeleteModal = signal(false);
    txPendingDeletion = signal<Transaction[]>([]);

    deleteTotalAmount = computed(() =>
        this.txPendingDeletion().reduce((sum, t) => sum + (t.amount || 0), 0)
    );

    txTypes = ['All', ...Object.values(TransactionType)];
    categories = TRANSACTION_CATEGORIES;
    banks = ['HDFC', 'SBI', 'ICICI', 'Axis', 'Kotak', 'CBP', 'Cash', 'Other'];

    modalCategories = computed(() => {
        const set = new Set<string>(this.categories);
        for (const t of this.all()) {
            if (t.category?.trim()) set.add(t.category.trim());
        }
        const cur = this.form().category?.trim();
        if (cur) set.add(cur);
        return Array.from(set);
    });

    modalBanks = computed(() => {
        const set = new Set<string>(this.banks);
        for (const t of this.all()) {
            if (t.bank?.trim()) set.add(t.bank.trim());
        }
        const cur = this.form().bank?.trim();
        if (cur) set.add(cur);
        return Array.from(set);
    });

    availableCategories = computed(() => {
        const dynamicCats = new Set<string>(this.categories);
        for (const t of this.all()) {
            if (t.category) dynamicCats.add(t.category);
        }
        return ['All', ...Array.from(dynamicCats)];
    });

    availableMonths = computed<MonthFilterOption[]>(() => {
        const counts = new Map<string, number>();
        for (const t of this.all()) {
            const d = this.formatDate(t.date);
            if (isNaN(d.getTime())) continue;
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            counts.set(key, (counts.get(key) || 0) + 1);
        }

        return Array.from(counts.entries())
            .sort((a, b) => b[0].localeCompare(a[0]))
            .map(([key, count]) => {
                const [yearStr, monthStr] = key.split('-');
                const dt = new Date(Number(yearStr), Number(monthStr) - 1, 1);
                return {
                    key,
                    label: dt.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
                    count,
                };
            });
    });

    isCustomMonthKey = computed(() => /^\d{4}-\d{2}$/.test(this.filterMonth()));

    selectedMonthLabel = computed(() => {
        const current = this.filterMonth();
        if (current === 'all') return 'Pick Month';
        if (current === 'this_month') return 'This Month';
        if (current === 'last_month') return 'Last Month';
        if (current === 'custom') return 'Custom Dates';
        const match = this.availableMonths().find((m) => m.key === current);
        return match ? match.label : current;
    });

    form = signal<Omit<Transaction, 'id'>>({
        type: TransactionType.Expense,
        amount: 0,
        description: '',
        category: 'Other',
        bank: '',
        date: new Date(),
        notes: '',
    });

    sortField = signal<'date' | 'description' | 'category' | 'type' | 'amount'>('date');
    sortDirection = signal<'asc' | 'desc'>('desc');

    private readHideAmountsPref(): boolean {
        try {
            return typeof localStorage !== 'undefined' && localStorage.getItem('hideTxAmounts') === 'true';
        } catch {
            return false;
        }
    }

    toggleHideAmounts(): void {
        this.hideAmounts.update((prev) => {
            const next = !prev;
            try {
                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('hideTxAmounts', String(next));
                }
            } catch {
                // ignore storage errors
            }
            return next;
        });
    }

    toggleSort(field: 'date' | 'description' | 'category' | 'type' | 'amount') {
        if (this.sortField() === field) {
            this.sortDirection.update((d) => (d === 'asc' ? 'desc' : 'asc'));
        } else {
            this.sortField.set(field);
            this.sortDirection.set(field === 'date' || field === 'amount' ? 'desc' : 'asc');
        }
    }

    getSortIcon(field: 'date' | 'description' | 'category' | 'type' | 'amount'): string {
        if (this.sortField() !== field) return 'unfold_more';
        return this.sortDirection() === 'asc' ? 'arrow_upward' : 'arrow_downward';
    }

    hasDateFilter = computed(() => !!(this.fromDate() || this.toDate()));

    hasAnyFilter = computed(() =>
        this.filterType() !== 'All' ||
        this.filterCategory() !== 'All' ||
        this.filterMonth() !== 'all' ||
        this.hasDateFilter() ||
        this.searchQuery().trim().length > 0
    );

    setMonthFilter(monthKey: string): void {
        this.filterMonth.set(monthKey);
        if (monthKey !== 'custom') {
            this.fromDate.set('');
            this.toDate.set('');
        }
    }

    toggleCustomDates(): void {
        const next = !this.showCustomDates();
        this.showCustomDates.set(next);
        if (!next && this.hasDateFilter()) {
            this.fromDate.set('');
            this.toDate.set('');
            if (this.filterMonth() === 'custom') {
                this.filterMonth.set('all');
            }
        }
    }

    onFromDateChange(value: string): void {
        this.fromDate.set(value);
        if (value || this.toDate()) {
            this.filterMonth.set('custom');
        } else if (this.filterMonth() === 'custom') {
            this.filterMonth.set('all');
        }
    }

    onToDateChange(value: string): void {
        this.toDate.set(value);
        if (value || this.fromDate()) {
            this.filterMonth.set('custom');
        } else if (this.filterMonth() === 'custom') {
            this.filterMonth.set('all');
        }
    }

    clearAllFilters(): void {
        this.filterType.set('All');
        this.filterCategory.set('All');
        this.filterMonth.set('all');
        this.fromDate.set('');
        this.toDate.set('');
        this.searchQuery.set('');
        this.showCustomDates.set(false);
    }

    private parseDateInput(dateStr: string, endOfDay: boolean): number {
        const parts = dateStr.split('-').map(Number);
        if (parts.length === 3 && parts.every((n) => !isNaN(n))) {
            const [y, m, d] = parts;
            return endOfDay
                ? new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
                : new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
        }
        const parsed = new Date(dateStr);
        return endOfDay ? parsed.setHours(23, 59, 59, 999) : parsed.setHours(0, 0, 0, 0);
    }

    filtered = computed(() => {
        let list = [...this.all()];

        if (this.filterType() !== 'All') {
            list = list.filter((t) => t.type === this.filterType());
        }

        if (this.filterCategory() !== 'All') {
            list = list.filter((t) => (t.category || 'Other') === this.filterCategory());
        }

        const monthFilter = this.filterMonth();
        if (monthFilter === 'this_month' || monthFilter === 'last_month') {
            const now = new Date();
            const target = monthFilter === 'this_month'
                ? new Date(now.getFullYear(), now.getMonth(), 1)
                : new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const tYear = target.getFullYear();
            const tMonth = target.getMonth();
            list = list.filter((t) => {
                const d = this.formatDate(t.date);
                return !isNaN(d.getTime()) && d.getFullYear() === tYear && d.getMonth() === tMonth;
            });
        } else if (/^\d{4}-\d{2}$/.test(monthFilter)) {
            const [yStr, mStr] = monthFilter.split('-');
            const targetYear = Number(yStr);
            const targetMonth = Number(mStr) - 1;
            list = list.filter((t) => {
                const d = this.formatDate(t.date);
                return !isNaN(d.getTime()) && d.getFullYear() === targetYear && d.getMonth() === targetMonth;
            });
        }

        const q = this.searchQuery().trim().toLowerCase();
        if (q) {
            list = list.filter(
                (t) =>
                    (t.description || '').toLowerCase().includes(q) ||
                    (t.category || '').toLowerCase().includes(q) ||
                    (t.bank || '').toLowerCase().includes(q) ||
                    (t.notes || '').toLowerCase().includes(q)
            );
        }

        const from = this.fromDate();
        const to = this.toDate();
        if (from) {
            const fromMs = this.parseDateInput(from, false);
            list = list.filter((t) => this.formatDate(t.date).getTime() >= fromMs);
        }
        if (to) {
            const toMs = this.parseDateInput(to, true);
            list = list.filter((t) => this.formatDate(t.date).getTime() <= toMs);
        }

        const field = this.sortField();
        const dir = this.sortDirection() === 'asc' ? 1 : -1;

        return list.sort((a, b) => {
            let diff = 0;
            switch (field) {
                case 'description':
                    diff = (a.description || '').localeCompare(b.description || '');
                    break;
                case 'category':
                    diff = (a.category || '').localeCompare(b.category || '');
                    break;
                case 'type':
                    diff = (a.type || '').localeCompare(b.type || '');
                    break;
                case 'amount':
                    diff = a.amount - b.amount;
                    break;
                case 'date':
                default:
                    diff = this.formatDate(a.date).getTime() - this.formatDate(b.date).getTime();
                    break;
            }
            return diff * dir;
        });
    });

    totalIncome = computed(() =>
        this.all().filter((t) => t.type === TransactionType.Income || t.type === TransactionType.Sell)
            .reduce((s, t) => s + t.amount, 0)
    );

    totalExpense = computed(() =>
        this.all().filter((t) => t.type === TransactionType.Expense || t.type === TransactionType.Buy)
            .reduce((s, t) => s + t.amount, 0)
    );

    filteredIncome = computed(() =>
        this.filtered().filter((t) => t.type === TransactionType.Income || t.type === TransactionType.Sell)
            .reduce((s, t) => s + (Number(t.amount) || 0), 0)
    );

    filteredExpense = computed(() =>
        this.filtered().filter((t) => t.type === TransactionType.Expense || t.type === TransactionType.Buy)
            .reduce((s, t) => s + (Number(t.amount) || 0), 0)
    );

    filteredNet = computed(() => this.filteredIncome() - this.filteredExpense());

    monthlyIncome = computed(() => {
        const now = new Date();
        const year = now.getFullYear();
        const month = now.getMonth();
        return this.all().filter((t) => {
            const d = this.formatDate(t.date);
            return (t.type === TransactionType.Income || t.type === TransactionType.Sell) &&
                d.getMonth() === month && d.getFullYear() === year;
        }).reduce((s, t) => s + t.amount, 0);
    });

    monthlyExpense = computed(() => {
        const now = new Date();
        const year = now.getFullYear();
        const month = now.getMonth();
        return this.all().filter((t) => {
            const d = this.formatDate(t.date);
            return (t.type === TransactionType.Expense || t.type === TransactionType.Buy) &&
                d.getMonth() === month && d.getFullYear() === year;
        }).reduce((s, t) => s + t.amount, 0);
    });

    monthlySpent = computed(() => this.monthlyExpense());

    private formatInr(val: number): string {
        return Math.abs(val).toLocaleString('en-IN', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0,
        });
    }

    private formatSignedInr(val: number): string {
        const sign = val > 0 ? '+' : val < 0 ? '-' : '';
        return `${sign}₹${this.formatInr(val)}`;
    }

    heroMainAmount = computed(() => this.formatSignedInr(this.filteredNet()));

    heroSubLabel = computed(() => {
        if (this.hasAnyFilter()) {
            return `Showing ${this.filtered().length} of ${this.all().length} transactions`;
        }
        return `Across ${this.all().length} recorded transactions`;
    });

    heroMetrics = computed<HeroMetricItem[]>(() => {
        const inc = this.filteredIncome();
        const exp = this.filteredExpense();
        const net = this.filteredNet();
        const mSpent = this.monthlySpent();
        const mIncome = this.monthlyIncome();
        const masked = this.hideAmounts();
        const savingsRate = inc > 0 ? Math.round((net / inc) * 100) : 0;

        return [
            {
                label: 'Income',
                value: `+₹${this.formatInr(inc)}`,
                subValue: masked ? 'This mo: ₹••••' : `This mo: ₹${this.formatInr(mIncome)}`,
                tone: 'positive',
            },
            {
                label: 'Expense',
                value: `-₹${this.formatInr(exp)}`,
                subValue: masked ? 'This mo: ₹••••' : `This mo: ₹${this.formatInr(mSpent)}`,
                tone: 'negative',
            },
            {
                label: 'Net Cashflow',
                value: this.formatSignedInr(net),
                subValue: inc > 0 ? `${savingsRate}% net margin` : `${this.filtered().length} entries`,
                tone: net >= 0 ? 'positive' : 'negative',
            },
            {
                label: 'Monthly Spent',
                value: `₹${this.formatInr(mSpent)}`,
                subValue: 'Current calendar month',
                tone: 'default',
            },
        ];
    });

    openAdd() {
        this.editingId.set(null);
        this.form.set({ type: TransactionType.Expense, amount: 0, description: '', category: 'Other', bank: '', date: new Date(), notes: '' });
        this.showModal.set(true);
    }

    openEdit(t: Transaction) {
        this.editingId.set(t.id!);
        this.form.set({ ...t });
        this.showModal.set(true);
    }

    closeModal() { this.showModal.set(false); }

    @HostListener('document:keydown.escape')
    onEscapeKey(): void {
        if (this.showModal()) {
            this.closeModal();
        }
    }

    updateForm(field: keyof Omit<Transaction, 'id'>, value: any) {
        this.form.update((f) => ({ ...f, [field]: value }));
    }

    toDateInputValue(date: any): string {
        return toLocalDateKey(date) || toLocalDateKey(new Date());
    }

    updateFormDate(val: string) {
        const d = parseDateSafe(val);
        if (d) {
            this.updateForm('date', d);
        }
    }

    async save() {
        if (this.saving()) return;
        const data = this.form();
        if (!data.description?.trim()) {
            this.snackbar.show('Description / label is required', 'error');
            return;
        }
        const amountNum = Number(data.amount);
        if (!Number.isFinite(amountNum) || amountNum <= 0) {
            this.snackbar.show('Amount must be greater than 0', 'error');
            return;
        }

        this.saving.set(true);
        try {
            const payload: Omit<Transaction, 'id'> = {
                ...data,
                description: data.description.trim(),
                amount: amountNum,
                date: parseDateSafe(data.date) || new Date(),
            };
            const id = this.editingId();
            if (id) {
                await this.txService.updateTransaction(id, payload);
                this.snackbar.show('Transaction updated', 'success');
            } else {
                await this.txService.addTransaction(payload);
                this.snackbar.show('Transaction added', 'success');
            }
            this.closeModal();
        } catch (err: any) {
            console.error('[Transactions] Save failed:', err);
            this.snackbar.show(err?.message || 'Failed to save transaction. Please try again.', 'error');
        } finally {
            this.saving.set(false);
        }
    }

    // ─── Multi-select & Delete ───────────────────
    toggleSelectMode() {
        if (this.selectMode()) {
            this.selectMode.set(false);
            this.selectedIds.set(new Set());
        } else {
            this.selectMode.set(true);
        }
    }

    toggleSelection(id: string) {
        this.selectedIds.update(set => {
            const next = new Set(set);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }

    isSelected(id: string): boolean {
        return this.selectedIds().has(id);
    }

    selectAll() {
        const allIds = this.filtered().filter(t => t.id).map(t => t.id!);
        this.selectedIds.set(new Set(allIds));
    }

    deselectAll() {
        this.selectedIds.set(new Set());
    }

    deleteSelected() {
        const ids = this.selectedIds();
        if (ids.size === 0) return;

        const toDelete = this.all().filter(t => t.id && ids.has(t.id));
        if (toDelete.length === 0) return;

        this.txPendingDeletion.set(toDelete);
        this.showDeleteModal.set(true);
    }

    delete(id: string) {
        const tx = this.all().find(t => t.id === id);
        if (!tx) return;

        this.txPendingDeletion.set([tx]);
        this.showDeleteModal.set(true);
    }

    closeDeleteModal(force = false) {
        if (this.deleting() && !force) return;
        this.showDeleteModal.set(false);
        this.txPendingDeletion.set([]);
    }

    async confirmDelete() {
        const toDelete = this.txPendingDeletion();
        const ids = toDelete.map(t => t.id!).filter(Boolean);
        if (ids.length === 0) {
            this.closeDeleteModal(true);
            return;
        }

        this.deleting.set(true);
        try {
            await this.txService.batchDeleteTransactions(ids);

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

            this.snackbar.show(
                `Successfully deleted ${ids.length} transaction${ids.length > 1 ? 's' : ''}`,
                'success'
            );
            this.closeDeleteModal(true);
        } catch (err: any) {
            console.error('[Transactions] Batch delete failed:', err);
            this.snackbar.show('Failed to delete transactions. Please try again.', 'error');
        } finally {
            this.deleting.set(false);
        }
    }

    getTypeClass(type: TransactionType) {
        return type === TransactionType.Income || type === TransactionType.Sell ? 'positive' : 'negative';
    }

    getTypeIcon(type: TransactionType) {
        const icons: Record<string, string> = { Income: 'arrow_upward', Sell: 'arrow_upward', Expense: 'arrow_downward', Buy: 'add_circle' };
        return icons[type] || 'circle';
    }

    exportCSV() {
        const txs = this.filtered();
        if (txs.length === 0) return;
        const rows = [
            ['Date', 'Type', 'Description', 'Category', 'Bank', 'Amount', 'Notes'],
            ...txs.map((t: any) => {
                const d = this.formatDate(t.date);
                return [
                    toLocalDateKey(d),
                    t.type,
                    `"${(t.description || '').replace(/"/g, '""')}"`,
                    `"${(t.category || '').replace(/"/g, '""')}"`,
                    `"${(t.bank || '').replace(/"/g, '""')}"`,
                    (t.amount || 0).toString(),
                    `"${(t.notes || '').replace(/"/g, '""')}"`
                ];
            }),
        ];
        const csv = rows.map((r) => r.join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `transactions_${toLocalDateKey()}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    formatDate(date: any): Date {
        if (date instanceof Date) return date;
        if (date?.seconds) return new Date(date.seconds * 1000);
        return new Date(date);
    }
}

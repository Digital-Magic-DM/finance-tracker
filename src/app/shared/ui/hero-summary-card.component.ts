import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';

export type HeroMetricTone =
  | 'default'
  | 'positive'
  | 'negative'
  | 'teal'
  | 'muted';

export interface HeroMetricItem {
  label: string;
  value: string;
  subValue?: string;
  tone?: HeroMetricTone;
  dashedUnderline?: boolean;
  tooltip?: string;
  maskedValue?: string;
  maskable?: boolean;
}

@Component({
  selector: 'app-hero-summary-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="unified-hero-card hero-summary-card" [class.is-compact]="compact()">
      <div class="hero-top-row">
        <div class="hero-title-box">
          @if (label() || hasCount()) {
            <div class="hero-label-row">
              @if (label()) {
                <span class="hero-label">{{ label() }}</span>
              }
              @if (hasCount()) {
                <span class="hero-count-badge">{{ count() }}</span>
              }
            </div>
          }

          @if (mainAmount()) {
            <div
              class="hero-main-amount"
              [class.tone-positive]="mainTone() === 'positive'"
              [class.tone-negative]="mainTone() === 'negative'"
              [class.tone-teal]="mainTone() === 'teal'"
              [class.tone-muted]="mainTone() === 'muted'">
              {{ displayMainAmount() }}
            </div>
          }

          @if (subLabel()) {
            <span class="hero-sub-label">{{ subLabel() }}</span>
          }
          <ng-content select="[hero-subtitle]"></ng-content>
        </div>

        <div class="hero-actions">
          <ng-content select="[hero-actions], [actions]"></ng-content>
          <ng-content></ng-content>
          @if (showMaskButton()) {
            <button
              type="button"
              class="btn-hero-mask"
              (click)="onToggleMask()"
              [title]="isMasked() ? 'Show amounts' : 'Hide amounts'"
              [attr.aria-label]="isMasked() ? 'Show amounts' : 'Hide amounts'"
              [attr.aria-pressed]="isMasked()">
              <span class="material-icons">{{ isMasked() ? 'visibility_off' : 'visibility' }}</span>
            </button>
          }
        </div>
      </div>

      @if (metrics().length > 0) {
        <div class="hero-divider"></div>

        <div
          class="hero-metrics-row"
          [style.--hero-metric-cols]="resolvedColumns()">
          @for (item of metrics(); track item.label + $index) {
            <div class="hero-metric-item" [title]="item.tooltip || ''">
              <span class="metric-label">{{ item.label }}</span>
              <span
                class="metric-value"
                [class.tone-positive]="item.tone === 'positive'"
                [class.tone-negative]="item.tone === 'negative'"
                [class.tone-teal]="item.tone === 'teal'"
                [class.tone-muted]="item.tone === 'muted'"
                [class.dashed-underline]="!!item.dashedUnderline">
                {{ displayMetricValue(item) }}
              </span>
              @if (item.subValue) {
                <span
                  class="metric-sub"
                  [class.tone-positive]="item.tone === 'positive'"
                  [class.tone-negative]="item.tone === 'negative'"
                  [class.tone-teal]="item.tone === 'teal'">
                  {{ displaySubValue(item) }}
                </span>
              }
            </div>
          }
        </div>
      }
    </section>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      max-width: 100%;
    }

    .hero-summary-card.is-compact {
      padding: 16px 20px;
      margin-bottom: 14px;
    }

    .hero-main-amount {
      &.tone-positive {
        color: var(--accent-emerald-text);
      }

      &.tone-negative {
        color: var(--accent-danger-blend);
      }

      &.tone-teal {
        color: var(--accent-emerald-text);
      }

      &.tone-muted {
        color: var(--text-muted);
      }
    }

    .hero-sub-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--text-muted);
    }

    .hero-actions:empty {
      display: none;
    }

    .btn-hero-mask {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 34px;
      height: 34px;
      border-radius: var(--radius-sm, 8px);
      border: 1px solid var(--border-color);
      background: var(--bg-secondary);
      color: var(--text-secondary);
      cursor: pointer;
      flex-shrink: 0;
      transition: all var(--transition-fast, 0.15s ease);

      .material-icons {
        font-size: 18px;
      }

      &:hover {
        color: var(--text-primary);
        border-color: var(--border-strong);
        background: var(--bg-card-hover);
      }
    }

    .hero-metrics-row {
      grid-template-columns: repeat(var(--hero-metric-cols, 3), minmax(0, 1fr));
    }

    @media (max-width: 640px) {
      .btn-hero-mask {
        width: 30px;
        height: 30px;

        .material-icons {
          font-size: 16px;
        }
      }

      .hero-metrics-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .hero-metric-item:nth-child(3):last-child {
        grid-column: span 2;
      }
    }
  `],
})
export class HeroSummaryCardComponent {
  readonly label = input<string>('');
  readonly count = input<number | string | null>(null);
  readonly mainAmount = input<string>('');
  readonly mainTone = input<HeroMetricTone>('default');
  readonly subLabel = input<string>('');
  readonly metrics = input<HeroMetricItem[]>([]);
  readonly columns = input<number | null>(null);
  readonly compact = input<boolean>(false);

  /**
   * Optional amount hiding flag. When a boolean is passed, the visibility
   * toggle button renders automatically unless showMaskToggle is false.
   */
  readonly hideAmounts = input<boolean | null>(null);
  readonly showMaskToggle = input<boolean | null>(null);
  readonly autoMask = input<boolean>(true);
  readonly maskedText = input<string>('••••••');

  readonly hideAmountsToggle = output<void>();
  readonly toggleHideAmounts = output<void>();
  readonly hideAmountsChange = output<boolean>();

  readonly hasCount = computed(() => {
    const val = this.count();
    return val !== null && val !== undefined && val !== '';
  });

  readonly isMasked = computed(() => this.hideAmounts() === true);

  readonly showMaskButton = computed(() => {
    const explicit = this.showMaskToggle();
    if (explicit !== null) return explicit;
    return this.hideAmounts() !== null;
  });

  readonly resolvedColumns = computed(() => {
    const override = this.columns();
    if (override !== null && override > 0) return Math.min(override, 4);
    const len = this.metrics().length;
    return Math.min(Math.max(len, 1), 4);
  });

  readonly displayMainAmount = computed(() => {
    const raw = this.mainAmount();
    if (!raw || !this.isMasked() || !this.autoMask()) return raw;
    if (raw.includes('•')) return raw;
    const prefixMatch = raw.match(/^[₹$€£+\-\s]+/);
    const prefix = prefixMatch ? prefixMatch[0].trim() : '';
    return prefix ? `${prefix}${this.maskedText()}` : this.maskedText();
  });

  displayMetricValue(item: HeroMetricItem): string {
    if (!this.isMasked() || !this.autoMask() || item.maskable === false) {
      return item.value;
    }
    if (item.maskedValue !== undefined) return item.maskedValue;
    if (item.value.includes('•')) return item.value;
    const prefixMatch = item.value.match(/^[₹$€£+\-\s]+/);
    const prefix = prefixMatch ? prefixMatch[0].trim() : '';
    return prefix ? `${prefix}${this.maskedText()}` : this.maskedText();
  }

  displaySubValue(item: HeroMetricItem): string {
    if (!item.subValue) return '';
    if (!this.isMasked() || !this.autoMask() || item.maskable === false) {
      return item.subValue;
    }
    if (item.subValue.includes('•')) return item.subValue;
    return item.subValue.replace(/\d[\d,]*(\.\d+)?/g, '••••');
  }

  onToggleMask(): void {
    const next = !this.isMasked();
    this.hideAmountsToggle.emit();
    this.toggleHideAmounts.emit();
    this.hideAmountsChange.emit(next);
  }
}

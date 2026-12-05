import {
  ChangeDetectionStrategy,
  Component,
  input,
  model,
  output,
} from '@angular/core';

@Component({
  selector: 'app-page-control-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pcb-bar" [class.is-compact]="compact()">
      <div
        class="pcb-left"
        [class.pcb-title-group]="!!(title() || subtitle() || (badge() !== null && badge() !== undefined && badge() !== ''))"
        [class.pcb-segments-slot]="!(title() || subtitle() || (badge() !== null && badge() !== undefined && badge() !== ''))">
        @if (title() || subtitle() || (badge() !== null && badge() !== undefined && badge() !== '')) {
          <div class="pcb-title-row">
            @if (title()) {
              <h1 class="pcb-title">{{ title() }}</h1>
            }
            @if (badge() !== null && badge() !== undefined && badge() !== '') {
              <span class="pcb-badge">{{ badge() }}</span>
            }
          </div>
          @if (subtitle()) {
            <p class="pcb-subtitle">
              <span>{{ subtitle() }}</span>
              <ng-content select="[bar-subtitle-meta]"></ng-content>
            </p>
          }
        }
        <ng-content select="[bar-left], [segments], [left]"></ng-content>
      </div>

      @if (showSearch()) {
        <div class="unified-search-wrap pcb-search">
          <span class="material-icons search-icon" aria-hidden="true">search</span>
          <input
            type="text"
            class="search-input"
            [placeholder]="searchPlaceholder()"
            [value]="searchQuery()"
            (input)="onSearchInput($event)"
            [attr.aria-label]="searchPlaceholder()"
          />
          @if (searchQuery()) {
            <button
              type="button"
              class="clear-search-btn"
              (click)="clearSearch()"
              title="Clear search"
              aria-label="Clear search">
              <span class="material-icons">close</span>
            </button>
          }
        </div>
      }

      <div class="pcb-center-slot">
        <ng-content select="[bar-center]"></ng-content>
      </div>

      <div class="pcb-actions">
        <ng-content select="[bar-actions], [actions]"></ng-content>
        <ng-content></ng-content>
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      max-width: 100%;
    }

    .pcb-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      width: 100%;
      max-width: 100%;
      margin-bottom: 16px;

      &.is-compact {
        margin-bottom: 12px;
        gap: 10px;
      }
    }

    .pcb-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      max-width: 100%;
      flex: 0 1 auto;

      &.pcb-segments-slot {
        flex: 0 0 auto;
        max-width: 100%;
      }

      &:empty {
        display: none;
      }
    }

    .pcb-title-group {
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
    }

    .pcb-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      max-width: 100%;
    }

    .pcb-title {
      font-size: 20px;
      font-weight: 800;
      letter-spacing: -0.02em;
      line-height: 1.2;
      color: var(--text-primary);
      margin: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .pcb-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 2px 8px;
      border-radius: var(--radius-full, 9999px);
      background: var(--bg-secondary);
      border: 1px solid var(--border-color);
      font-size: 11px;
      font-weight: 700;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }

    .pcb-subtitle {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 12.5px;
      color: var(--text-muted);
      margin: 0;
      line-height: 1.35;
    }

    .pcb-search {
      flex: 1 1 220px;
      min-width: 180px;
      max-width: 380px;
    }

    .pcb-center-slot {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;

      &:empty {
        display: none;
      }
    }

    .pcb-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      flex-wrap: wrap;
      margin-left: auto;
      max-width: 100%;

      &:empty {
        display: none;
      }
    }

    @media (max-width: 768px) {
      .pcb-bar {
        gap: 10px;
        margin-bottom: 12px;
      }

      .pcb-title {
        font-size: 18px;
      }

      .pcb-segments-slot {
        flex: 1 1 100%;
      }

      .pcb-search {
        flex: 1 1 100%;
        min-width: 0;
        max-width: 100%;
      }

      .pcb-actions {
        width: auto;
        justify-content: flex-end;
      }
    }
  `],
})
export class PageControlBarComponent {
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  readonly badge = input<string | number | null>(null);
  readonly showSearch = input<boolean>(false);
  readonly searchPlaceholder = input<string>('Search...');
  readonly compact = input<boolean>(false);

  /** Two-way bindable search query model (exposes [searchQuery], [(searchQuery)], (searchQueryChange)). */
  readonly searchQuery = model<string>('');
  readonly searchCleared = output<void>();

  onSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement | null)?.value ?? '';
    this.searchQuery.set(value);
  }

  clearSearch(): void {
    this.searchQuery.set('');
    this.searchCleared.emit();
  }
}

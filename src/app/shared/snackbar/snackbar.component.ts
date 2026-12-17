import { Component, inject, computed, ChangeDetectionStrategy } from '@angular/core';
import { SnackbarService } from '../../services/snackbar.service';

@Component({
  selector: 'app-snackbar',
  standalone: true,
  template: `
    @if (state().visible) {
      <div class="snackbar" [class]="state().type" [class.has-action]="state().action">
        <div class="snackbar-content">
          <span class="material-icons snackbar-icon">{{ icon() }}</span>
          <span class="snackbar-msg">{{ state().message }}</span>
        </div>

        <div class="snackbar-actions">
          @if (state().action; as action) {
            <button type="button" class="btn-snack-action" (click)="handleAction(action)">
              {{ action.label }}
            </button>
          }
          <button type="button" class="btn-snack-close" (click)="snackbar.dismiss()" aria-label="Dismiss notification">
            <span class="material-icons">close</span>
          </button>
        </div>
      </div>
    }
  `,
  styles: [`
    .snackbar {
      position: fixed;
      bottom: 28px;
      left: 50%;
      transform: translateX(-50%);
      z-index: var(--z-toast, 20000);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 11px 14px 11px 16px;
      border-radius: 12px;
      font-size: 13.5px;
      font-weight: 600;
      color: #ffffff;
      box-shadow: var(--shadow-lg);
      animation: snackSlideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1);
      max-width: min(520px, calc(100vw - 24px));
      min-width: min(300px, calc(100vw - 24px));
      border: 1px solid rgba(255, 255, 255, 0.16);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
    }

    @media (max-width: 768px) {
      .snackbar {
        bottom: calc(76px + env(safe-area-inset-bottom));
        max-width: calc(100vw - 24px);
        min-width: min(280px, calc(100vw - 24px));
      }
    }

    .snackbar-content {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex: 1;
    }

    .snackbar.success {
      background: rgba(0, 168, 126, 0.96);
    }

    .snackbar.error {
      background: rgba(220, 56, 46, 0.96);
    }

    .snackbar.info {
      background: rgba(15, 23, 42, 0.94);
    }

    .snackbar-icon {
      font-size: 20px;
      flex-shrink: 0;
    }

    .snackbar-msg {
      flex: 1;
      line-height: 1.35;
    }

    .snackbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    .btn-snack-action {
      background: #ffffff;
      color: #0f172a;
      border: none;
      padding: 5px 12px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      transition: opacity 0.15s ease;
      white-space: nowrap;

      &:hover {
        opacity: 0.92;
      }

      &:active {
        transform: scale(0.97);
      }
    }

    .btn-snack-close {
      background: none;
      border: none;
      color: #ffffff;
      padding: 4px;
      display: flex;
      align-items: center;
      opacity: 0.72;
      cursor: pointer;
      transition: opacity 0.15s ease;

      &:hover {
        opacity: 1;
      }

      .material-icons {
        font-size: 18px;
      }
    }

    @keyframes snackSlideUp {
      from {
        opacity: 0;
        transform: translateX(-50%) translateY(24px);
      }

      to {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SnackbarComponent {
  snackbar = inject(SnackbarService);
  state = this.snackbar.state;

  icon = computed(() => {
    const t = this.state().type;
    if (t === 'success') return 'check_circle';
    if (t === 'error') return 'error_outline';
    return 'info';
  });

  handleAction(action: { label: string; callback: () => void }) {
    action.callback();
    this.snackbar.dismiss();
  }
}

import {
  Component,
  signal,
  inject,
  OnInit,
  ChangeDetectionStrategy,
  computed,
} from '@angular/core';
import {
  NavigationEnd,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter, map } from 'rxjs/operators';
import { Meta } from '@angular/platform-browser';
import { SidebarComponent } from './sidebar/sidebar.component';
import { ToolbarComponent } from './toolbar/toolbar.component';
import { AiChatComponent } from '../shared/ai-chat/ai-chat.component';
import { PinLockComponent } from '../shared/pin-lock/pin-lock.component';
import { SecurityRemediationModalComponent } from '../shared/security-remediation-modal/security-remediation-modal.component';
import { PinSecurityService } from '../services/pin-security.service';
import { DeviceSessionService } from '../services/device-session.service';
import { SipService } from '../services/sip.service';

interface MobileNavTab {
  label: string;
  icon: string;
  route: string;
}

const SECONDARY_ROUTES = [
  '/app/sip',
  '/app/goals',
  '/app/essentials',
  '/app/emi',
  '/app/settings',
  '/app/market',
];

@Component({
  selector: 'app-layout',
  standalone: true,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    SidebarComponent,
    ToolbarComponent,
    AiChatComponent,
    PinLockComponent,
    SecurityRemediationModalComponent,
  ],
  templateUrl: './layout.component.html',
  styleUrl: './layout.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LayoutComponent implements OnInit {
  private meta = inject(Meta);
  private router = inject(Router);
  pinSecurity = inject(PinSecurityService);
  deviceSessionService = inject(DeviceSessionService);
  sipService = inject(SipService); // Eagerly trigger market-aware auto-update engine
  sidebarOpen = signal(false);
  sidebarCollapsed = signal(localStorage.getItem('fintracker_sidebar_collapsed') === 'true');

  readonly mobileNavTabs: readonly MobileNavTab[] = [
    { label: 'Dashboard', icon: 'dashboard', route: '/app/dashboard' },
    { label: 'Assets', icon: 'account_balance_wallet', route: '/app/assets' },
    { label: 'Transactions', icon: 'receipt_long', route: '/app/transactions' },
    { label: 'Analytics', icon: 'analytics', route: '/app/analytics' },
  ];

  private currentUrl = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  );

  readonly isMoreRouteActive = computed(() => {
    const url = this.currentUrl();
    return SECONDARY_ROUTES.some((prefix) => url.startsWith(prefix));
  });

  ngOnInit() {
    // Prevent all /app/* routes from being indexed by search engines.
    this.meta.updateTag({ name: 'robots', content: 'noindex, nofollow' });
  }

  toggleSidebar() {
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      this.sidebarOpen.update((v) => !v);
    } else {
      this.toggleSidebarCollapse();
    }
  }

  closeSidebar() {
    this.sidebarOpen.set(false);
  }

  toggleSidebarCollapse() {
    this.sidebarCollapsed.update((v) => {
      const next = !v;
      try {
        localStorage.setItem('fintracker_sidebar_collapsed', String(next));
      } catch {}
      return next;
    });
  }
}

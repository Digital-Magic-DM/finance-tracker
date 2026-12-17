import { Component, inject, output, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from '../../services/auth.service';
import { Router, NavigationEnd, RouterLink } from '@angular/router';
import { filter, map, startWith } from 'rxjs/operators';
import { toSignal } from '@angular/core/rxjs-interop';
import { AiService } from '../../services/ai.service';
import { DeviceSessionService, DeviceSession } from '../../services/device-session.service';
import { FloatingMenuTriggerDirective } from '../../shared/ui';

@Component({
  selector: 'app-toolbar',
  standalone: true,
  imports: [RouterLink, FloatingMenuTriggerDirective],
  templateUrl: './toolbar.component.html',
  styleUrl: './toolbar.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ToolbarComponent {
  authService = inject(AuthService);
  aiService = inject(AiService);
  deviceSessionService = inject(DeviceSessionService);
  private router = inject(Router);

  sidebarToggle = output<void>();

  pageTitle = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      startWith(null),
      map(() => {
        const urlWithoutQuery = this.router.url.split('?')[0];
        if (urlWithoutQuery.includes('assets/analysis')) {
          return 'Portfolio Analysis';
        }
        const parts = urlWithoutQuery.split('/');
        const segment = parts[2] || parts[1] || 'dashboard';
        const titles: Record<string, string> = {
          dashboard: 'Dashboard',
          assets: 'Assets',
          transactions: 'Transactions',
          sip: 'SIP',
          goals: 'Financial Goals',
          analytics: 'Analytics',
          essentials: 'Essentials',
          emi: 'EMI & Loans',
          market: 'Market Watch',
          settings: 'Settings',
        };
        return titles[segment] || (segment.charAt(0).toUpperCase() + segment.slice(1));
      })
    ),
    { initialValue: 'Dashboard' }
  );

  verifyDevice(sessionId: string) {
    this.deviceSessionService.verifySession(sessionId);
  }

  reportDevice(session: DeviceSession) {
    this.deviceSessionService.markSessionCompromised(session);
    FloatingMenuTriggerDirective.closeAll();
  }

  dismissBanner(sessionId: string) {
    this.deviceSessionService.dismissBanner(sessionId);
  }

  async signOut() {
    FloatingMenuTriggerDirective.closeAll();
    await this.deviceSessionService.removeCurrentSession();
    this.authService.signOut().subscribe();
  }
}

import { Component, inject, output, ChangeDetectionStrategy } from '@angular/core';
import { AuthService } from '../../services/auth.service';
import { ThemeService } from '../../services/theme.service';
import { Router, NavigationEnd, RouterLink } from '@angular/router';
import { filter, map } from 'rxjs/operators';
import { toSignal } from '@angular/core/rxjs-interop';
import { AiService } from '../../services/ai.service';
import { PwaService } from '../../services/pwa.service';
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
  themeService = inject(ThemeService);
  aiService = inject(AiService);
  pwaService = inject(PwaService);
  deviceSessionService = inject(DeviceSessionService);
  private router = inject(Router);

  sidebarToggle = output<void>();

  pageTitle = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => {
        const urlWithoutQuery = this.router.url.split('?')[0];
        if (urlWithoutQuery.includes('assets/analysis')) {
          return 'Portfolio Analysis';
        }
        const parts = urlWithoutQuery.split('/');
        const url = parts[2] || parts[1] || 'dashboard';
        const title = url.split('-')[0];
        return title.charAt(0).toUpperCase() + title.slice(1);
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

  signOut() {
    FloatingMenuTriggerDirective.closeAll();
    this.authService.signOut().subscribe();
  }
}

import { Component, inject, output, input, computed, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { DeviceSessionService } from '../../services/device-session.service';
import { PwaService } from '../../services/pwa.service';
import { ThemeService } from '../../services/theme.service';
import { SectionVisibilityService } from '../../services/section-visibility.service';
import { AppSectionId } from '../../shared/utils/section-visibility.util';
import { VERSION } from '../../../environments/version';

interface NavItem {
    id: AppSectionId;
    label: string;
    icon: string;
    route: string;
    isDev?: boolean;
}

@Component({
    selector: 'app-sidebar',
    standalone: true,
    imports: [RouterLink, RouterLinkActive],
    templateUrl: './sidebar.component.html',
    styleUrl: './sidebar.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SidebarComponent {
    private authService = inject(AuthService);
    private deviceSession = inject(DeviceSessionService);
    public pwaService = inject(PwaService);
    public themeService = inject(ThemeService);
    private sectionVisibility = inject(SectionVisibilityService);
    collapsed = input(false);
    closeSidebar = output<void>();
    toggleCollapse = output<void>();
    appVersion = VERSION;

    readonly isLocalhost =
        typeof window !== 'undefined' &&
        (window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1');

    readonly navItems = computed<readonly NavItem[]>(() => {
        const vis = this.sectionVisibility.visibility();
        const items: NavItem[] = this.sectionVisibility.sections
            .filter((s) => vis[s.id] !== false)
            .map((s) => ({
                id: s.id,
                label: s.label,
                icon: s.icon,
                route: s.route,
            }));
        if (this.isLocalhost) {
            items.push({
                id: 'settings',
                label: 'CAS Parser Test',
                icon: 'science',
                route: '/dev/cas-parser',
                isDev: true,
            });
        }
        return items;
    });

    async signOut() {
        await this.deviceSession.removeCurrentSession();
        this.authService.signOut().subscribe();
    }
}

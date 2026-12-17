import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { PinSecurityService } from '../services/pin-security.service';
import { BiometricService } from '../services/biometric.service';
import { firstValueFrom } from 'rxjs';

export const authGuard: CanActivateFn = async () => {
    const authService = inject(AuthService);
    const pinSecurity = inject(PinSecurityService);
    const biometricService = inject(BiometricService);
    const router = inject(Router);

    const user = await firstValueFrom(authService.user$);
    if (!user) {
        router.navigate(['/']);
        return false;
    }

    if (!authService.isEmailVerifiedUser(user)) {
        router.navigate(['/login'], { queryParams: { verify: '1' } });
        return false;
    }

    // Mandatory PIN Setup: ensure user cannot bypass PIN configuration
    const hasPin = await pinSecurity.ensureLoaded(user.uid);
    if (!hasPin) {
        router.navigate(['/setup-pin']);
        return false;
    }

    // Pre-warm biometric capability & enrollment state before PinLock mounts
    void biometricService.ensureReady(user.uid);

    return true;
};

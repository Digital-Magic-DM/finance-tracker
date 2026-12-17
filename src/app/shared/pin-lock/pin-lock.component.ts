import { Component, computed, inject, signal, HostListener, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PinSecurityService } from '../../services/pin-security.service';
import { AuthService } from '../../services/auth.service';
import { BiometricService } from '../../services/biometric.service';
import { DeviceSessionService } from '../../services/device-session.service';

@Component({
    selector: 'app-pin-lock',
    standalone: true,
    imports: [CommonModule],
    templateUrl: './pin-lock.component.html',
    styleUrl: './pin-lock.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PinLockComponent implements OnInit {
    pinSecurity = inject(PinSecurityService);
    authService = inject(AuthService);
    biometric = inject(BiometricService);
    private deviceSession = inject(DeviceSessionService);

    enteredPin = signal<string>('');
    error = signal<string>('');
    isVerifying = signal<boolean>(false);
    showForgotModal = signal<boolean>(false);
    shakeError = signal<boolean>(false);

    readonly maxDigits = 6;
    readonly dotSlots = computed(() => {
        const count = this.pinSecurity.hasKnownPinLength()
            ? this.pinSecurity.pinLength()
            : Math.max(4, Math.min(6, Math.max(this.enteredPin().length, 4)));
        return Array.from({ length: count }, (_, i) => i + 1);
    });

    ngOnInit() {
        // If fingerprint / biometric authentication is enabled, prompt user automatically
        if (this.biometric.isAvailable() && this.biometric.isEnabled()) {
            setTimeout(() => {
                this.triggerBiometricUnlock();
            }, 350);
        }
    }

    async triggerBiometricUnlock() {
        if (this.isVerifying() || this.biometric.isPrompting()) return;
        this.error.set('');
        const res = await this.biometric.authenticate();
        if (res.success) {
            this.pinSecurity.unlockWithBiometric();
        } else if (!res.cancelled && res.message) {
            this.error.set(res.message);
        }
    }

    @HostListener('window:keydown', ['$event'])
    handleKeyboard(event: KeyboardEvent) {
        if (this.showForgotModal()) return;

        if (event.key >= '0' && event.key <= '9') {
            this.appendDigit(event.key);
        } else if (event.key === 'Backspace') {
            this.deleteDigit();
        } else if (event.key === 'Enter') {
            if (this.enteredPin().length >= 4) {
                this.verifyEnteredPin(this.enteredPin());
            }
        } else if (event.key === 'Escape') {
            this.clearPin();
        }
    }

    appendDigit(digit: string) {
        if (this.isVerifying()) return;
        const lockSecs = this.pinSecurity.getLockoutRemainingSeconds();
        if (lockSecs > 0) {
            this.error.set(`Too many failed attempts. Try again in ${lockSecs}s.`);
            return;
        }
        this.error.set('');

        const limit = this.pinSecurity.hasKnownPinLength()
            ? this.pinSecurity.pinLength()
            : this.maxDigits;

        if (this.enteredPin().length < limit) {
            const next = this.enteredPin() + digit;
            this.enteredPin.set(next);

            if (this.pinSecurity.hasKnownPinLength() && next.length === limit) {
                this.verifyEnteredPin(next);
            }
        }
    }

    deleteDigit() {
        if (this.isVerifying()) return;
        this.error.set('');
        const current = this.enteredPin();
        if (current.length > 0) {
            this.enteredPin.set(current.slice(0, -1));
        }
    }

    clearPin() {
        this.enteredPin.set('');
        this.error.set('');
    }

    async verifyEnteredPin(pin: string) {
        if (pin.length < 4) return;
        const lockSecs = this.pinSecurity.getLockoutRemainingSeconds();
        if (lockSecs > 0) {
            this.error.set(`Too many failed attempts. Try again in ${lockSecs}s.`);
            this.enteredPin.set('');
            return;
        }
        this.isVerifying.set(true);
        try {
            const success = await this.pinSecurity.unlock(pin);
            if (!success) {
                const postLockSecs = this.pinSecurity.getLockoutRemainingSeconds();
                this.error.set(
                    postLockSecs > 0
                        ? `Too many failed attempts. Locked for ${postLockSecs}s.`
                        : 'Incorrect PIN. Please try again.'
                );
                this.triggerShake();
                this.enteredPin.set('');
            }
        } finally {
            this.isVerifying.set(false);
        }
    }

    private triggerShake() {
        this.shakeError.set(true);
        setTimeout(() => this.shakeError.set(false), 500);
    }

    async signOutToReset() {
        this.pinSecurity.isLocked.set(false);
        await this.deviceSession.removeCurrentSession();
        this.authService.signOut().subscribe();
    }
}

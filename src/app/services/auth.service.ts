import { Injectable, inject, computed, Injector, runInInjectionContext } from '@angular/core';
import {
    Auth,
    GoogleAuthProvider,
    User,
    signInWithPopup,
    signOut,
    user,
    signInWithEmailAndPassword,
    createUserWithEmailAndPassword,
    updateProfile,
    sendEmailVerification,
    sendPasswordResetEmail,
    updatePassword
} from '@angular/fire/auth';
import { Router } from '@angular/router';
import { from, Observable } from 'rxjs';
import { toSignal } from '@angular/core/rxjs-interop';

@Injectable({ providedIn: 'root' })
export class AuthService {
    private auth = inject(Auth);
    private router = inject(Router);
    private injector = inject(Injector);

    readonly user$ = user(this.auth);
    readonly firebaseUser = toSignal(this.user$);
    readonly isLoggedIn = computed(() => !!this.firebaseUser());

    signInWithGoogle(): Observable<any> {
        return runInInjectionContext(this.injector, () => {
            const provider = new GoogleAuthProvider();
            return from(signInWithPopup(this.auth, provider));
        });
    }

    signInWithEmail(email: string, password: string): Observable<any> {
        return runInInjectionContext(this.injector, () => {
            return from(signInWithEmailAndPassword(this.auth, email, password));
        });
    }

    signUpWithEmail(email: string, password: string, displayName: string): Observable<any> {
        return runInInjectionContext(this.injector, () => {
            return from(
                createUserWithEmailAndPassword(this.auth, email, password).then(async (credential) => {
                    await updateProfile(credential.user, { displayName });
                    await sendEmailVerification(credential.user).catch(() => {});
                    return credential;
                })
            );
        });
    }

    resendVerificationEmail(): Observable<void> {
        return runInInjectionContext(this.injector, () => {
            const current = this.auth.currentUser;
            if (!current) {
                return from(Promise.reject(new Error('Not authenticated.')));
            }
            return from(sendEmailVerification(current));
        });
    }

    isEmailVerifiedUser(u: User | null | undefined): boolean {
        if (!u) return false;
        const usesPassword = u.providerData?.some((p) => p.providerId === 'password');
        return !usesPassword || u.emailVerified === true;
    }

    signOut(): Observable<void> {
        return runInInjectionContext(this.injector, () => {
            try {
                // Purge legacy unscoped local caches to prevent cross-account bleed
                const legacyKeys = [
                    'finance_tracker_sips_v2',
                    'finance_tracker_sip_last_schedule_sync',
                    'finance_tracker_emi_loans_v1',
                    'finance_tracker_user_income_set',
                    'finance_tracker_user_monthly_income',
                    'finance_tracker_tax_regime',
                    'finance_tracker_tax_slab_rate',
                    'fintracker_goals_v1',
                    'fintracker_gemini_key',
                    'fintracker_gemini_model',
                    'fintracker_visible_sections',
                    'custom_analytics_configs',
                ];
                for (const key of legacyKeys) {
                    localStorage.removeItem(key);
                }
            } catch {
                // ignore storage errors
            }
            return from(
                signOut(this.auth).then(() => {
                    this.router.navigate(['/']);
                })
            );
        });
    }

    getCurrentUser() {
        return this.auth.currentUser;
    }

    async getIdToken(): Promise<string | null> {
        const user = this.auth.currentUser;
        if (!user) return null;
        try {
            return await user.getIdToken();
        } catch {
            return null;
        }
    }

    getLoginProvider(): 'google' | 'password' | 'other' {
        const user = this.auth.currentUser;
        if (!user || !user.providerData || user.providerData.length === 0) return 'other';
        const providers = user.providerData.map((p) => p.providerId);
        if (providers.includes('google.com')) return 'google';
        if (providers.includes('password')) return 'password';
        return 'other';
    }

    sendPasswordReset(email?: string): Observable<void> {
        return runInInjectionContext(this.injector, () => {
            const targetEmail = email || this.auth.currentUser?.email;
            if (!targetEmail) {
                return from(Promise.reject(new Error('No email address found for this account.')));
            }
            return from(sendPasswordResetEmail(this.auth, targetEmail));
        });
    }

    updateUserPassword(newPassword: string): Observable<void> {
        return runInInjectionContext(this.injector, () => {
            const user = this.auth.currentUser;
            if (!user) {
                return from(Promise.reject(new Error('User is not authenticated.')));
            }
            return from(updatePassword(user, newPassword));
        });
    }
}

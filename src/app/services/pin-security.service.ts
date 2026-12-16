import { Injectable, inject, signal } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Firestore, doc, getDoc, setDoc, deleteDoc } from '@angular/fire/firestore';
import { SnackbarService } from './snackbar.service';

export interface PinSecurityState {
    hasPin: boolean;
    requireOnLaunch: boolean;
}

@Injectable({
    providedIn: 'root'
})
export class PinSecurityService {
    private auth = inject(Auth);
    private firestore = inject(Firestore);
    private snackbar = inject(SnackbarService);

    readonly isPinSet = signal<boolean>(false);
    readonly isLocked = signal<boolean>(false);
    readonly requireLaunchLock = signal<boolean>(true);
    readonly isLoaded = signal<boolean>(false);
    readonly pinLength = signal<number>(4);
    readonly hasKnownPinLength = signal<boolean>(false);
    readonly lockoutUntil = signal<number>(0);

    private currentPinHash: string | null = null;
    private currentPinSalt: string | null = null;
    private failedAttempts = 0;
    private loadPromiseMap = new Map<string, Promise<boolean>>();

    private safeGetLocal(key: string): string | null {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    }

    private safeSetLocal(key: string, val: string): void {
        try {
            localStorage.setItem(key, val);
        } catch {
            // ignore
        }
    }

    private safeRemoveLocal(key: string): void {
        try {
            localStorage.removeItem(key);
        } catch {
            // ignore
        }
    }

    private safeGetSession(key: string): string | null {
        try {
            return sessionStorage.getItem(key);
        } catch {
            return null;
        }
    }

    private safeSetSession(key: string, val: string): void {
        try {
            sessionStorage.setItem(key, val);
        } catch {
            // ignore
        }
    }

    private safeRemoveSession(key: string): void {
        try {
            sessionStorage.removeItem(key);
        } catch {
            // ignore
        }
    }

    constructor() {
        // Reactively watch for auth state changes to load PIN security
        this.auth.onAuthStateChanged((user) => {
            if (user) {
                this.loadSecuritySettings(user.uid);
            } else {
                this.resetState();
            }
        });
    }

    /**
     * Ensures PIN security configuration is loaded from localStorage and Firestore.
     * Used by route guards to prevent bypassing mandatory PIN setup.
     */
    async ensureLoaded(uid?: string): Promise<boolean> {
        const targetUid = uid || this.auth.currentUser?.uid;
        if (!targetUid) return false;

        // Fast path: check localStorage synchronously
        const keys = this.getStorageKeys(targetUid);
        const localHash = this.safeGetLocal(keys.hash);
        const localSalt = this.safeGetLocal(keys.salt);
        const localLaunch = this.safeGetLocal(keys.launchLock);
        const localLen = Number(this.safeGetLocal(keys.length) || 0);
        const isSessionUnlocked = this.safeGetSession(keys.unlockedSession) === 'true';

        if (localLaunch !== null) {
            this.requireLaunchLock.set(localLaunch === 'true');
        }
        if (localLen >= 4 && localLen <= 6) {
            this.pinLength.set(localLen);
            this.hasKnownPinLength.set(true);
        }

        if (localHash && localSalt) {
            this.currentPinHash = localHash;
            this.currentPinSalt = localSalt;
            this.isPinSet.set(true);

            // Crucial: Set isLocked synchronously BEFORE router-outlet or any component mounts
            if (this.requireLaunchLock() && !isSessionUnlocked) {
                this.isLocked.set(true);
            } else {
                this.isLocked.set(false);
            }
            this.isLoaded.set(true);
            return true;
        }

        // If already loaded and verified from Firestore, return current status
        if (this.isLoaded()) {
            return this.isPinSet();
        }

        // Check if a load is already in-flight for this user
        if (!this.loadPromiseMap.has(targetUid)) {
            const p = this.loadSecuritySettings(targetUid).then(() => this.isPinSet());
            this.loadPromiseMap.set(targetUid, p);
        }

        return this.loadPromiseMap.get(targetUid)!;
    }

    private getStorageKeys(uid: string) {
        return {
            hash: `fintracker_pin_hash_${uid}`,
            salt: `fintracker_pin_salt_${uid}`,
            length: `fintracker_pin_length_${uid}`,
            launchLock: `fintracker_pin_launch_lock_${uid}`,
            unlockedSession: `fintracker_pin_unlocked_${uid}`,
            lockoutUntil: `fintracker_pin_lockout_${uid}`,
        };
    }

    async loadSecuritySettings(uid: string) {
        const keys = this.getStorageKeys(uid);

        // 1. Check local storage first for instant responsiveness
        let localHash = this.safeGetLocal(keys.hash);
        let localSalt = this.safeGetLocal(keys.salt);
        const localLaunch = this.safeGetLocal(keys.launchLock);
        const localLen = Number(this.safeGetLocal(keys.length) || 0);
        const savedLockout = Number(this.safeGetLocal(keys.lockoutUntil) || 0);
        const isSessionUnlocked = this.safeGetSession(keys.unlockedSession) === 'true';

        this.lockoutUntil.set(savedLockout > Date.now() ? savedLockout : 0);
        if (localLen >= 4 && localLen <= 6) {
            this.pinLength.set(localLen);
            this.hasKnownPinLength.set(true);
        }

        if (localLaunch !== null) {
            this.requireLaunchLock.set(localLaunch === 'true');
        }

        // 2. Fetch from Firestore to sync across devices
        try {
            const secDocRef = doc(this.firestore, `users/${uid}/settings/security`);
            const snap = await getDoc(secDocRef);
            if (snap.exists()) {
                const data = snap.data();
                if (data['pinHash'] && data['pinSalt']) {
                    localHash = data['pinHash'];
                    localSalt = data['pinSalt'];
                    this.safeSetLocal(keys.hash, localHash!);
                    this.safeSetLocal(keys.salt, localSalt!);
                }
                if (typeof data['pinLength'] === 'number' && data['pinLength'] >= 4 && data['pinLength'] <= 6) {
                    this.pinLength.set(data['pinLength']);
                    this.hasKnownPinLength.set(true);
                    this.safeSetLocal(keys.length, String(data['pinLength']));
                }
                if (typeof data['requireOnLaunch'] === 'boolean') {
                    this.requireLaunchLock.set(data['requireOnLaunch']);
                    this.safeSetLocal(keys.launchLock, String(data['requireOnLaunch']));
                }
            } else if (localHash && localSalt) {
                // Migrate local PIN to Firestore if not already there
                await setDoc(secDocRef, {
                    pinHash: localHash,
                    pinSalt: localSalt,
                    ...(this.hasKnownPinLength() ? { pinLength: this.pinLength() } : {}),
                    requireOnLaunch: this.requireLaunchLock(),
                    updatedAt: new Date().toISOString()
                }, { merge: true });
            }
        } catch (err) {
            console.warn('[PinSecurity] Firestore sync notice (offline or permissions):', err);
        }

        this.currentPinHash = localHash;
        this.currentPinSalt = localSalt;

        if (localHash && localSalt) {
            this.isPinSet.set(true);
            // If launch lock is enabled and session is not yet unlocked in this tab, lock
            if (this.requireLaunchLock() && !isSessionUnlocked) {
                this.isLocked.set(true);
            } else {
                this.isLocked.set(false);
            }
        } else {
            this.isPinSet.set(false);
            this.isLocked.set(false);
        }

        this.isLoaded.set(true);
    }

    private resetState() {
        this.isPinSet.set(false);
        this.isLocked.set(false);
        this.pinLength.set(4);
        this.hasKnownPinLength.set(false);
        this.lockoutUntil.set(0);
        this.failedAttempts = 0;
        this.currentPinHash = null;
        this.currentPinSalt = null;
        this.isLoaded.set(false);
        this.loadPromiseMap.clear();
    }

    private async hashLegacySha256(pin: string, salt: string): Promise<string> {
        const encoder = new TextEncoder();
        const data = encoder.encode(`${salt}:fintracker_secret:${pin}`);
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    private async hashPin(pin: string, salt: string): Promise<string> {
        const encoder = new TextEncoder();
        const baseKey = await crypto.subtle.importKey(
            'raw',
            encoder.encode(pin),
            'PBKDF2',
            false,
            ['deriveBits']
        );
        const derivedBits = await crypto.subtle.deriveBits(
            {
                name: 'PBKDF2',
                salt: encoder.encode(`${salt}:fintracker_pin_v2`),
                iterations: 100000,
                hash: 'SHA-256',
            },
            baseKey,
            256
        );
        const hex = Array.from(new Uint8Array(derivedBits)).map(b => b.toString(16).padStart(2, '0')).join('');
        return `v2:${hex}`;
    }

    private generateSalt(): string {
        const randomValues = new Uint8Array(16);
        crypto.getRandomValues(randomValues);
        return Array.from(randomValues).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    /**
     * Set a new security PIN (first-time setup)
     */
    async setPin(pin: string): Promise<{ success: boolean; message: string }> {
        const uid = this.auth.currentUser?.uid;
        if (!uid) return { success: false, message: 'Please sign in to set a security PIN.' };

        if (this.isPinSet()) {
            return { success: false, message: 'PIN is already configured. Use Change PIN in Settings.' };
        }

        if (!/^\d{4,6}$/.test(pin)) {
            return { success: false, message: 'PIN must be between 4 and 6 numeric digits.' };
        }

        try {
            const salt = this.generateSalt();
            const hash = await this.hashPin(pin, salt);
            const keys = this.getStorageKeys(uid);

            this.safeSetLocal(keys.hash, hash);
            this.safeSetLocal(keys.salt, salt);
            this.safeSetLocal(keys.length, String(pin.length));
            this.safeSetLocal(keys.launchLock, 'true');
            this.safeSetSession(keys.unlockedSession, 'true');

            this.currentPinHash = hash;
            this.currentPinSalt = salt;
            this.pinLength.set(pin.length);
            this.hasKnownPinLength.set(true);
            this.isPinSet.set(true);
            this.isLocked.set(false);
            this.requireLaunchLock.set(true);
            this.loadPromiseMap.clear();

            // Sync with Firestore
            try {
                const secDocRef = doc(this.firestore, `users/${uid}/settings/security`);
                await setDoc(secDocRef, {
                    pinHash: hash,
                    pinSalt: salt,
                    pinLength: pin.length,
                    requireOnLaunch: true,
                    updatedAt: new Date().toISOString()
                }, { merge: true });
            } catch (fsErr) {
                console.warn('[PinSecurity] Firestore sync failed, saved locally:', fsErr);
            }

            this.snackbar.show('Security PIN successfully configured and enabled!', 'success');
            return { success: true, message: 'Security PIN set successfully.' };
        } catch (err: any) {
            return { success: false, message: err.message || 'Failed to set PIN.' };
        }
    }

    getLockoutRemainingSeconds(): number {
        const remaining = this.lockoutUntil() - Date.now();
        return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
    }

    /**
     * Verify if the entered PIN matches the active PIN (auto-upgrades legacy SHA-256 to PBKDF2 v2)
     */
    async verifyPin(pin: string): Promise<boolean> {
        if (!this.currentPinHash || !this.currentPinSalt) return false;
        if (this.getLockoutRemainingSeconds() > 0) return false;

        let valid = false;
        if (this.currentPinHash.startsWith('v2:')) {
            const testHash = await this.hashPin(pin, this.currentPinSalt);
            valid = testHash === this.currentPinHash;
        } else {
            const legacyHash = await this.hashLegacySha256(pin, this.currentPinSalt);
            valid = legacyHash === this.currentPinHash;
            if (valid) {
                // Transparently upgrade hash to PBKDF2 v2 and persist pinLength
                const uid = this.auth.currentUser?.uid;
                const upgradedHash = await this.hashPin(pin, this.currentPinSalt);
                this.currentPinHash = upgradedHash;
                this.pinLength.set(pin.length);
                this.hasKnownPinLength.set(true);
                if (uid) {
                    const keys = this.getStorageKeys(uid);
                    this.safeSetLocal(keys.hash, upgradedHash);
                    this.safeSetLocal(keys.length, String(pin.length));
                    setDoc(doc(this.firestore, `users/${uid}/settings/security`), {
                        pinHash: upgradedHash,
                        pinLength: pin.length,
                        updatedAt: new Date().toISOString(),
                    }, { merge: true }).catch(() => {});
                }
            }
        }

        const uid = this.auth.currentUser?.uid;
        if (valid) {
            this.failedAttempts = 0;
            this.lockoutUntil.set(0);
            if (uid) this.safeRemoveLocal(this.getStorageKeys(uid).lockoutUntil);
        } else {
            this.failedAttempts += 1;
            if (this.failedAttempts >= 5) {
                const multiplier = Math.min(300, 30 * Math.pow(2, this.failedAttempts - 5));
                const until = Date.now() + multiplier * 1000;
                this.lockoutUntil.set(until);
                if (uid) this.safeSetLocal(this.getStorageKeys(uid).lockoutUntil, String(until));
            }
        }
        return valid;
    }

    /**
     * Change existing security PIN
     */
    async changePin(oldPin: string, newPin: string): Promise<{ success: boolean; message: string }> {
        const uid = this.auth.currentUser?.uid;
        if (!uid) return { success: false, message: 'User not authenticated.' };

        if (!await this.verifyPin(oldPin)) {
            return { success: false, message: 'Current PIN is incorrect.' };
        }

        if (!/^\d{4,6}$/.test(newPin)) {
            return { success: false, message: 'New PIN must be between 4 and 6 numeric digits.' };
        }

        if (oldPin === newPin) {
            return { success: false, message: 'New PIN must be different from the current PIN.' };
        }

        try {
            const newSalt = this.generateSalt();
            const newHash = await this.hashPin(newPin, newSalt);
            const keys = this.getStorageKeys(uid);

            this.safeSetLocal(keys.hash, newHash);
            this.safeSetLocal(keys.salt, newSalt);
            this.safeSetLocal(keys.length, String(newPin.length));
            this.safeSetSession(keys.unlockedSession, 'true');

            this.currentPinHash = newHash;
            this.currentPinSalt = newSalt;
            this.pinLength.set(newPin.length);
            this.hasKnownPinLength.set(true);

            // Sync with Firestore
            try {
                const secDocRef = doc(this.firestore, `users/${uid}/settings/security`);
                await setDoc(secDocRef, {
                    pinHash: newHash,
                    pinSalt: newSalt,
                    pinLength: newPin.length,
                    updatedAt: new Date().toISOString()
                }, { merge: true });
            } catch (fsErr) {
                console.warn('[PinSecurity] Firestore sync error:', fsErr);
            }

            this.snackbar.show('Security PIN updated successfully.', 'success');
            return { success: true, message: 'PIN updated successfully.' };
        } catch (err: any) {
            return { success: false, message: err.message || 'Failed to update PIN.' };
        }
    }

    /**
     * Remove / Disable security PIN
     */
    async removePin(currentPin: string): Promise<{ success: boolean; message: string }> {
        const uid = this.auth.currentUser?.uid;
        if (!uid) return { success: false, message: 'User not authenticated.' };

        if (!await this.verifyPin(currentPin)) {
            return { success: false, message: 'Current PIN is incorrect.' };
        }

        try {
            const keys = this.getStorageKeys(uid);
            this.safeRemoveLocal(keys.hash);
            this.safeRemoveLocal(keys.salt);
            this.safeRemoveLocal(keys.length);
            this.safeRemoveLocal(keys.launchLock);
            this.safeRemoveLocal(keys.lockoutUntil);
            this.safeRemoveSession(keys.unlockedSession);

            this.currentPinHash = null;
            this.currentPinSalt = null;
            this.pinLength.set(4);
            this.hasKnownPinLength.set(false);
            this.isPinSet.set(false);
            this.isLocked.set(false);
            this.loadPromiseMap.clear();

            try {
                const secDocRef = doc(this.firestore, `users/${uid}/settings/security`);
                await deleteDoc(secDocRef);
            } catch (fsErr) {
                console.warn('[PinSecurity] Firestore delete error:', fsErr);
            }

            this.snackbar.show('Security PIN has been removed.', 'info');
            return { success: true, message: 'Security PIN removed.' };
        } catch (err: any) {
            return { success: false, message: err.message || 'Failed to remove PIN.' };
        }
    }

    /**
     * Immediately lock the application
     */
    lock() {
        const uid = this.auth.currentUser?.uid;
        if (uid) {
            const keys = this.getStorageKeys(uid);
            this.safeRemoveSession(keys.unlockedSession);
        }
        this.isLocked.set(true);
        this.snackbar.show('FinTracker locked.', 'info');
    }

    /**
     * Unlock the application with PIN
     */
    async unlock(pin: string): Promise<boolean> {
        const isValid = await this.verifyPin(pin);
        if (isValid) {
            const uid = this.auth.currentUser?.uid;
            if (uid) {
                const keys = this.getStorageKeys(uid);
                this.safeSetSession(keys.unlockedSession, 'true');
            }
            this.isLocked.set(false);
            this.snackbar.show('Access granted.', 'success');
            return true;
        }
        return false;
    }

    /**
     * Unlock the application with Biometrics / Fingerprint
     */
    unlockWithBiometric(): boolean {
        const uid = this.auth.currentUser?.uid;
        if (uid) {
            const keys = this.getStorageKeys(uid);
            this.safeSetSession(keys.unlockedSession, 'true');
        }
        this.isLocked.set(false);
        this.snackbar.show('Access granted via biometrics.', 'success');
        return true;
    }

    /**
     * Toggle require PIN on app launch
     */
    async setRequireLaunchLock(enabled: boolean) {
        this.requireLaunchLock.set(enabled);
        const uid = this.auth.currentUser?.uid;
        if (uid) {
            const keys = this.getStorageKeys(uid);
            this.safeSetLocal(keys.launchLock, String(enabled));
            try {
                const secDocRef = doc(this.firestore, `users/${uid}/settings/security`);
                await setDoc(secDocRef, {
                    requireOnLaunch: enabled,
                    updatedAt: new Date().toISOString()
                }, { merge: true });
            } catch (e) {
                console.warn('Could not save launch lock to Firestore:', e);
            }
        }
        this.snackbar.show(enabled ? 'PIN required on every launch' : 'PIN launch requirement disabled', 'info');
    }
}

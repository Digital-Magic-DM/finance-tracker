import { Injectable, inject, signal } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Firestore, doc, setDoc, getDoc } from '@angular/fire/firestore';
import { SnackbarService } from './snackbar.service';
import { isGestureBlockedWebAuthnError, isMobileBrowserDevice } from '../shared/utils/biometric.util';

function bufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
}

function base64ToBuffer(base64: string): ArrayBuffer {
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
}

/** Converts an ASN.1 DER-encoded ECDSA P-256 signature to raw IEEE P1363 (r || s, 64 bytes) for WebCrypto. */
function derEcdsaToP1363(der: Uint8Array): Uint8Array {
    if (der.length < 8 || der[0] !== 0x30) return der;
    let offset = 2;
    if (der[1] & 0x80) offset = 2 + (der[1] & 0x7f);
    if (der[offset] !== 0x02) return der;
    const rLen = der[offset + 1];
    const rBytes = der.slice(offset + 2, offset + 2 + rLen);
    offset += 2 + rLen;
    if (der[offset] !== 0x02) return der;
    const sLen = der[offset + 1];
    const sBytes = der.slice(offset + 2, offset + 2 + sLen);

    const out = new Uint8Array(64);
    const rTrim = rBytes.length > 32 ? rBytes.slice(rBytes.length - 32) : rBytes;
    const sTrim = sBytes.length > 32 ? sBytes.slice(sBytes.length - 32) : sBytes;
    out.set(rTrim, 32 - rTrim.length);
    out.set(sTrim, 64 - sTrim.length);
    return out;
}

@Injectable({
    providedIn: 'root'
})
export class BiometricService {
    private auth = inject(Auth);
    private firestore = inject(Firestore);
    private snackbar = inject(SnackbarService);

    readonly isSupported = signal<boolean>(false);
    readonly isAvailable = signal<boolean>(false);
    readonly isEnabled = signal<boolean>(false);
    readonly isPrompting = signal<boolean>(false);
    readonly isMobileDevice = signal<boolean>(isMobileBrowserDevice());

    private availabilityChecked = false;
    private availabilityPromise: Promise<boolean> | null = null;
    private loadPromiseMap = new Map<string, Promise<void>>();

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
            // ignore storage access errors in private browsing
        }
    }

    constructor() {
        const currentUser = this.auth.currentUser;
        if (currentUser) {
            this.hydrateLocalState(currentUser.uid);
        }
        void this.checkAvailability();
        this.auth.onAuthStateChanged((user) => {
            if (user) {
                this.hydrateLocalState(user.uid);
                void this.loadBiometricState(user.uid);
            } else {
                this.isEnabled.set(false);
                this.loadPromiseMap.clear();
            }
        });
    }

    private hydrateLocalState(uid: string): boolean {
        const localEnabled = this.safeGetLocal(`fintracker_biometric_enabled_${uid}`) === 'true';
        const hasLocalCred = !!this.safeGetLocal(`fintracker_biometric_cred_${uid}`);
        const enabled = localEnabled && hasLocalCred;
        this.isEnabled.set(enabled);
        return enabled;
    }

    /**
     * Ensures hardware biometric availability and user preference state have finished resolving.
     */
    async ensureReady(uid?: string): Promise<{ available: boolean; enabled: boolean }> {
        const targetUid = uid || this.auth.currentUser?.uid;
        if (targetUid) {
            this.hydrateLocalState(targetUid);
        }

        const [available] = await Promise.all([
            this.availabilityChecked ? Promise.resolve(this.isAvailable()) : this.checkAvailability(),
            targetUid ? this.loadBiometricState(targetUid) : Promise.resolve(),
        ]);

        return { available, enabled: this.isEnabled() };
    }

    /**
     * Check if device has hardware platform biometric authenticator (Fingerprint, TouchID, FaceID)
     */
    async checkAvailability(): Promise<boolean> {
        if (this.availabilityPromise) return this.availabilityPromise;
        if (typeof window === 'undefined') return false;

        this.availabilityPromise = (async () => {
            const isSecure = window.isSecureContext || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
            if (!isSecure) {
                this.isSupported.set(false);
                this.isAvailable.set(false);
                this.availabilityChecked = true;
                return false;
            }

            const hasWebAuthn = !!window.PublicKeyCredential &&
                typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function';

            this.isSupported.set(hasWebAuthn);

            if (!hasWebAuthn) {
                this.isAvailable.set(false);
                this.availabilityChecked = true;
                return false;
            }

            try {
                const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
                this.isAvailable.set(available);
                this.availabilityChecked = true;
                return available;
            } catch (e) {
                console.warn('[BiometricService] Platform authenticator check error:', e);
                this.isAvailable.set(false);
                this.availabilityChecked = true;
                return false;
            } finally {
                this.availabilityPromise = null;
            }
        })();

        return this.availabilityPromise;
    }

    /**
     * Load user biometric preference from localStorage and Firestore
     */
    async loadBiometricState(uid: string): Promise<void> {
        this.hydrateLocalState(uid);
        if (this.loadPromiseMap.has(uid)) {
            return this.loadPromiseMap.get(uid)!;
        }

        const task = (async () => {
            try {
                const secDocRef = doc(this.firestore, `users/${uid}/settings/security`);
                const snap = await getDoc(secDocRef);
                if (snap.exists()) {
                    const data = snap.data();
                    if (typeof data['biometricEnabled'] === 'boolean') {
                        // Sync preference only if this device still holds a registered credential
                        const hasLocalCred = !!this.safeGetLocal(`fintracker_biometric_cred_${uid}`);
                        if (data['biometricEnabled'] && hasLocalCred) {
                            this.isEnabled.set(true);
                            this.safeSetLocal(`fintracker_biometric_enabled_${uid}`, 'true');
                        } else if (!data['biometricEnabled']) {
                            this.isEnabled.set(false);
                            this.safeSetLocal(`fintracker_biometric_enabled_${uid}`, 'false');
                        }
                    }
                }
            } catch {
                // Offline fallback is fine
            } finally {
                this.loadPromiseMap.delete(uid);
            }
        })();

        this.loadPromiseMap.set(uid, task);
        return task;
    }

    /**
     * Register device fingerprint/biometrics
     */
    async enableBiometrics(): Promise<{ success: boolean; message: string }> {
        const user = this.auth.currentUser;
        if (!user) return { success: false, message: 'Please sign in first.' };

        const available = await this.checkAvailability();
        if (!available) {
            return {
                success: false,
                message: 'Fingerprint or biometric sensor is not available or supported on this device/browser.'
            };
        }

        this.isPrompting.set(true);
        try {
            const challenge = new Uint8Array(32);
            crypto.getRandomValues(challenge);

            const userId = new TextEncoder().encode(user.uid);

            const publicKeyOptions: PublicKeyCredentialCreationOptions = {
                challenge,
                rp: {
                    name: 'FinTracker Personal Finance',
                    id: window.location.hostname
                },
                user: {
                    id: userId,
                    name: user.email || user.uid,
                    displayName: user.displayName || 'FinTracker User'
                },
                pubKeyCredParams: [
                    { alg: -7, type: 'public-key' },   // ES256
                    { alg: -257, type: 'public-key' }  // RS256
                ],
                authenticatorSelection: {
                    authenticatorAttachment: 'platform',
                    userVerification: 'required',
                    residentKey: 'preferred'
                },
                timeout: 60000,
                attestation: 'none'
            };

            const credential = await navigator.credentials.create({
                publicKey: publicKeyOptions
            }) as PublicKeyCredential;

            if (!credential) {
                return { success: false, message: 'Biometric registration was not completed.' };
            }

            const credIdBase64 = bufferToBase64(credential.rawId);
            this.safeSetLocal(`fintracker_biometric_cred_${user.uid}`, credIdBase64);
            this.safeSetLocal(`fintracker_biometric_enabled_${user.uid}`, 'true');

            // Store public key SPKI when browser exposes it for signature verification during unlock
            const attResp = credential.response as AuthenticatorAttestationResponse;
            if (typeof attResp.getPublicKey === 'function') {
                const spki = attResp.getPublicKey();
                const alg = typeof attResp.getPublicKeyAlgorithm === 'function' ? attResp.getPublicKeyAlgorithm() : -7;
                if (spki) {
                    this.safeSetLocal(`fintracker_biometric_pub_${user.uid}`, bufferToBase64(spki));
                    this.safeSetLocal(`fintracker_biometric_alg_${user.uid}`, String(alg));
                }
            }
            this.isEnabled.set(true);

            // Sync with Firestore
            try {
                const secDocRef = doc(this.firestore, `users/${user.uid}/settings/security`);
                await setDoc(secDocRef, {
                    biometricEnabled: true,
                    biometricUpdatedAt: new Date().toISOString()
                }, { merge: true });
            } catch (e) {
                console.warn('[BiometricService] Could not sync biometric setting to Firestore:', e);
            }

            this.snackbar.show('Fingerprint & Biometric Unlock enabled!', 'success');
            return { success: true, message: 'Fingerprint unlock successfully enabled.' };
        } catch (err: any) {
            console.warn('[BiometricService] Enrollment error:', err);
            if (err.name === 'NotAllowedError') {
                return { success: false, message: 'Biometric prompt was cancelled or timed out.' };
            }
            return { success: false, message: err.message || 'Failed to setup fingerprint unlock.' };
        } finally {
            this.isPrompting.set(false);
        }
    }

    /**
     * Disable device fingerprint unlock
     */
    async disableBiometrics(): Promise<void> {
        const user = this.auth.currentUser;
        if (user) {
            this.safeSetLocal(`fintracker_biometric_enabled_${user.uid}`, 'false');
            try {
                const secDocRef = doc(this.firestore, `users/${user.uid}/settings/security`);
                await setDoc(secDocRef, {
                    biometricEnabled: false,
                    biometricUpdatedAt: new Date().toISOString()
                }, { merge: true });
            } catch (e) {
                console.warn('[BiometricService] Firestore sync error:', e);
            }
        }
        this.isEnabled.set(false);
        this.snackbar.show('Fingerprint unlock has been disabled.', 'info');
    }

    /**
     * Authenticate user with their fingerprint / platform biometrics
     */
    async authenticate(): Promise<{ success: boolean; message?: string; cancelled?: boolean; requiresUserGesture?: boolean }> {
        const user = this.auth.currentUser;
        if (!user) return { success: false, message: 'Not authenticated.' };

        if (!this.isEnabled()) {
            return { success: false, message: 'Fingerprint unlock is not enabled.' };
        }

        const credIdBase64 = this.safeGetLocal(`fintracker_biometric_cred_${user.uid}`);
        if (!credIdBase64) {
            return { success: false, message: 'No biometric credential found for this device. Please unlock with PIN and re-enable fingerprint unlock.' };
        }
        this.isPrompting.set(true);

        const navWithActivation = typeof navigator !== 'undefined'
            ? (navigator as Navigator & { userActivation?: { isActive?: boolean } })
            : undefined;
        const hadUserActivation = navWithActivation?.userActivation?.isActive ?? false;
        const promptStartMs = Date.now();

        try {
            const challenge = new Uint8Array(32);
            crypto.getRandomValues(challenge);

            const getOptions: PublicKeyCredentialRequestOptions = {
                challenge,
                timeout: 60000,
                userVerification: 'required',
                allowCredentials: [
                    {
                        id: base64ToBuffer(credIdBase64),
                        type: 'public-key',
                        transports: ['internal']
                    }
                ]
            };

            const assertion = await navigator.credentials.get({
                publicKey: getOptions
            }) as PublicKeyCredential | null;

            if (!assertion || assertion.type !== 'public-key') {
                return { success: false, message: 'Biometric verification failed.' };
            }

            const resp = assertion.response as AuthenticatorAssertionResponse;
            const clientDataText = new TextDecoder().decode(resp.clientDataJSON);
            const clientData = JSON.parse(clientDataText);
            const expectedChallenge = btoa(String.fromCharCode(...challenge))
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/, '');

            if (
                clientData?.type !== 'webauthn.get' ||
                clientData?.challenge !== expectedChallenge ||
                clientData?.origin !== window.location.origin
            ) {
                return { success: false, message: 'Biometric challenge or origin verification failed.' };
            }

            const authData = new Uint8Array(resp.authenticatorData);
            const flags = authData[32] ?? 0;
            const userPresent = (flags & 0x01) !== 0;
            const userVerified = (flags & 0x04) !== 0;
            if (!userPresent || !userVerified) {
                return { success: false, message: 'Device did not confirm user verification.' };
            }

            // If we have stored SPKI public key, verify cryptographic WebAuthn signature
            const pubB64 = this.safeGetLocal(`fintracker_biometric_pub_${user.uid}`);
            const alg = Number(this.safeGetLocal(`fintracker_biometric_alg_${user.uid}`) || '-7');
            if (pubB64 && (alg === -7 || alg === -257)) {
                const signedData = new Uint8Array(authData.length + 32);
                signedData.set(authData, 0);
                const clientHash = await crypto.subtle.digest('SHA-256', resp.clientDataJSON);
                signedData.set(new Uint8Array(clientHash), authData.length);

                const spkiBuf = base64ToBuffer(pubB64);
                if (alg === -7) {
                    const key = await crypto.subtle.importKey('spki', spkiBuf, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
                    const rawSig = derEcdsaToP1363(new Uint8Array(resp.signature));
                    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, rawSig as BufferSource, signedData);
                    if (!ok) return { success: false, message: 'Biometric cryptographic signature invalid.' };
                } else {
                    const key = await crypto.subtle.importKey('spki', spkiBuf, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
                    const ok = await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, resp.signature, signedData);
                    if (!ok) return { success: false, message: 'Biometric cryptographic signature invalid.' };
                }
            }

            return { success: true };
        } catch (err: any) {
            const elapsedMs = Date.now() - promptStartMs;
            if (isGestureBlockedWebAuthnError(err?.name, hadUserActivation, elapsedMs)) {
                return {
                    success: false,
                    cancelled: true,
                    requiresUserGesture: true,
                    message: 'Tap anywhere above the keypad or tap Fingerprint to verify.',
                };
            }
            if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
                return { success: false, cancelled: true, message: 'Fingerprint scan was cancelled.' };
            }
            console.warn('[BiometricService] Authentication error:', err);
            return { success: false, message: err?.message || 'Biometric authentication failed.' };
        } finally {
            this.isPrompting.set(false);
        }
    }
}

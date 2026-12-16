import { Injectable, inject, Injector, runInInjectionContext } from '@angular/core';
import {
    Firestore,
    collectionData,
    query,
    orderBy,
} from '@angular/fire/firestore';
import {
    collection,
    doc,
    addDoc,
    updateDoc,
    deleteDoc,
    getDocs,
    writeBatch,
    deleteField,
} from 'firebase/firestore';
import { Auth, user } from '@angular/fire/auth';
import { toObservable } from '@angular/core/rxjs-interop';
import { combineLatest, Observable, of, switchMap } from 'rxjs';
import { Asset } from '../models/finance.models';
import { PinSecurityService } from './pin-security.service';

@Injectable({ providedIn: 'root' })
export class AssetService {
    private firestore = inject(Firestore);
    private auth = inject(Auth);
    private injector = inject(Injector);
    private pinSecurity = inject(PinSecurityService, { optional: true });
    private locked$ = this.pinSecurity ? toObservable(this.pinSecurity.isLocked) : of(false);

    private getCollectionRef() {
        if (this.pinSecurity?.isLocked()) return null;
        const uid = this.auth.currentUser?.uid;
        if (!uid) return null;
        return collection(this.firestore, `users/${uid}/assets`);
    }

    getAssets(): Observable<Asset[]> {
        return combineLatest([user(this.auth), this.locked$]).pipe(
            switchMap(([currentUser, locked]) => {
                if (!currentUser || locked) return of([]);
                return new Observable<Asset[]>((subscriber) =>
                    runInInjectionContext(this.injector, () => {
                        const col = collection(this.firestore, `users/${currentUser.uid}/assets`);
                        const q = query(col, orderBy('name'));
                        const sub = (collectionData(q, { idField: 'id' }) as Observable<Asset[]>).subscribe(subscriber);
                        return () => sub.unsubscribe();
                    })
                );
            })
        );
    }

    async addAsset(asset: Omit<Asset, 'id'>): Promise<void> {
        const col = this.getCollectionRef();
        if (!col) throw new Error('User not authenticated');
        await addDoc(col, asset as any);
    }

    async updateAsset(id: string, asset: Partial<Asset>): Promise<void> {
        const uid = this.auth.currentUser?.uid;
        if (!uid) throw new Error('User not authenticated');
        const ref = doc(this.firestore, `users/${uid}/assets/${id}`);
        await updateDoc(ref, asset as any);
    }

    async deleteAsset(id: string): Promise<void> {
        const uid = this.auth.currentUser?.uid;
        if (!uid) throw new Error('User not authenticated');
        const ref = doc(this.firestore, `users/${uid}/assets/${id}`);
        await deleteDoc(ref);
    }

    /**
     * Delete multiple assets in atomic batches (Firestore allows up to 500 operations per batch).
     * Commits all deletions atomically at once to prevent multiple snapshot reloads and excessive API calls.
     */
    async batchDeleteAssets(ids: string[]): Promise<void> {
        const uid = this.auth.currentUser?.uid;
        if (!uid) throw new Error('User not authenticated');
        if (!ids || ids.length === 0) return;

        const CHUNK_SIZE = 500;
        for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
            const chunk = ids.slice(i, i + CHUNK_SIZE);
            const batch = writeBatch(this.firestore);
            for (const id of chunk) {
                const ref = doc(this.firestore, `users/${uid}/assets/${id}`);
                batch.delete(ref);
            }
            await batch.commit();
        }
    }

    /**
     * Update multiple assets in atomic batches (Firestore allows up to 500 operations per batch).
     * Commits all updates atomically at once to prevent multiple individual API calls.
     */
    async batchUpdateAssets(updates: { id: string; changes: Partial<Asset> }[]): Promise<void> {
        const uid = this.auth.currentUser?.uid;
        if (!uid || updates.length === 0) return;

        const CHUNK_SIZE = 500;
        for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
            const chunk = updates.slice(i, i + CHUNK_SIZE);
            const batch = writeBatch(this.firestore);
            for (const item of chunk) {
                const ref = doc(this.firestore, `users/${uid}/assets/${item.id}`);
                const payload: any = {};
                for (const [key, val] of Object.entries(item.changes)) {
                    payload[key] = (val === undefined || val === null || val === '') ? deleteField() : val;
                }
                batch.update(ref, payload);
            }
            await batch.commit();
        }
    }

    /**
     * Get a one-time snapshot of the user's assets.
     */
    async getAssetsSnapshot(): Promise<Asset[]> {
        const col = this.getCollectionRef();
        if (!col) return [];
        const snapshot = await getDocs(query(col, orderBy('name')));
        return snapshot.docs.map(d => ({ id: d.id, ...(d.data() as any) } as Asset));
    }

    /**
     * Save or update imported assets to Firestore.
     * Supports 'create', 'update', or 'skip' per item.
     */
    async batchSaveAssets(
        items: {
            asset: Omit<Asset, 'id'>;
            existingAsset?: Asset;
            action: 'create' | 'update' | 'skip';
        }[]
    ): Promise<{ created: number; updated: number; skipped: number }> {
        console.log('[AssetService] batchSaveAssets called with', items.length, 'items');

        let created = 0;
        let updated = 0;
        let skipped = 0;

        for (const item of items) {
            try {
                if (item.action === 'skip') {
                    skipped++;
                    continue;
                }

                if (item.action === 'update' && item.existingAsset?.id) {
                    console.log('[AssetService] Updating existing asset:', item.existingAsset.name);
                    const now = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
                    await this.updateAsset(item.existingAsset.id, {
                        quantity: item.asset.quantity,
                        buyPrice: item.asset.buyPrice,
                        currentPrice: item.asset.currentPrice || item.existingAsset.currentPrice,
                        lastUpdated: now,
                        lastUpdatedDate: item.asset.lastUpdatedDate || item.existingAsset.lastUpdatedDate,
                        navDate: item.asset.navDate || item.existingAsset.navDate,
                        symbol: item.asset.symbol || item.existingAsset.symbol,
                        currency: item.asset.currency || item.existingAsset.currency,
                        appSource: item.asset.appSource || item.existingAsset.appSource,
                        notes: item.asset.notes || item.existingAsset.notes,
                    });
                    updated++;
                } else {
                    console.log('[AssetService] Creating new asset:', item.asset.name);
                    await this.addAsset(item.asset);
                    created++;
                }
            } catch (err) {
                console.error('[AssetService] Failed to process asset:', item.asset.name, err);
            }
        }

        console.log('[AssetService] Import complete. Created:', created, 'Updated:', updated, 'Skipped:', skipped);
        return { created, updated, skipped };
    }
}

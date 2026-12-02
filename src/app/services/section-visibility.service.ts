import { Injectable, inject, signal, computed } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Firestore, doc, getDoc, setDoc } from '@angular/fire/firestore';
import {
  APP_SECTIONS,
  AppSectionConfig,
  AppSectionId,
  SectionVisibilityMap,
  createDefaultVisibilityMap,
  normalizeVisibilityMap,
} from '../shared/utils/section-visibility.util';

const STORAGE_KEY_PREFIX = 'fintracker_visible_sections';

@Injectable({ providedIn: 'root' })
export class SectionVisibilityService {
  private auth = inject(Auth);
  private firestore = inject(Firestore);

  readonly sections: readonly AppSectionConfig[] = APP_SECTIONS;
  readonly toggleableSections: readonly AppSectionConfig[] = APP_SECTIONS.filter(
    (s) => !s.locked
  );

  private readonly _visibility = signal<SectionVisibilityMap>(
    this.readLocal(null)
  );
  readonly visibility = this._visibility.asReadonly();

  readonly hiddenCount = computed(
    () =>
      this.toggleableSections.filter((s) => !this._visibility()[s.id]).length
  );

  constructor() {
    this.auth.onAuthStateChanged((user) => {
      if (user) {
        this._visibility.set(this.readLocal(user.uid));
        this.loadFromFirestore(user.uid);
      } else {
        this._visibility.set(this.readLocal(null));
      }
    });
  }

  isVisible(id: AppSectionId): boolean {
    return this._visibility()[id] !== false;
  }

  toggleSection(id: AppSectionId): void {
    const cfg = APP_SECTIONS.find((s) => s.id === id);
    if (!cfg || cfg.locked) return;
    this.setSection(id, !this.isVisible(id));
  }

  setSection(id: AppSectionId, visible: boolean): void {
    const cfg = APP_SECTIONS.find((s) => s.id === id);
    if (!cfg || cfg.locked) return;

    const next: SectionVisibilityMap = {
      ...this._visibility(),
      [id]: visible,
    };
    this._visibility.set(next);
    this.persist(next);
  }

  resetAll(): void {
    const next = createDefaultVisibilityMap();
    this._visibility.set(next);
    this.persist(next);
  }

  private getStorageKey(uid: string | null): string {
    return uid ? `${STORAGE_KEY_PREFIX}_${uid}` : STORAGE_KEY_PREFIX;
  }

  private readLocal(uid: string | null): SectionVisibilityMap {
    try {
      const raw =
        localStorage.getItem(this.getStorageKey(uid)) ??
        localStorage.getItem(STORAGE_KEY_PREFIX);
      if (raw) {
        return normalizeVisibilityMap(JSON.parse(raw));
      }
    } catch {
      // Ignore storage or parse errors
    }
    return createDefaultVisibilityMap();
  }

  private persist(map: SectionVisibilityMap): void {
    const uid = this.auth.currentUser?.uid || null;
    try {
      const serialized = JSON.stringify(map);
      localStorage.setItem(this.getStorageKey(uid), serialized);
      localStorage.setItem(STORAGE_KEY_PREFIX, serialized);
    } catch {
      // Ignore storage quota errors
    }

    if (uid) {
      const prefRef = doc(this.firestore, `users/${uid}/settings/preferences`);
      setDoc(
        prefRef,
        {
          visibleSections: map,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      ).catch((err) => {
        console.warn('[SectionVisibility] Firestore sync notice:', err);
      });
    }
  }

  private async loadFromFirestore(uid: string): Promise<void> {
    try {
      const prefRef = doc(this.firestore, `users/${uid}/settings/preferences`);
      const snap = await getDoc(prefRef);
      if (snap.exists()) {
        const data = snap.data();
        if (data?.['visibleSections']) {
          const normalized = normalizeVisibilityMap(data['visibleSections']);
          this._visibility.set(normalized);
          try {
            const serialized = JSON.stringify(normalized);
            localStorage.setItem(this.getStorageKey(uid), serialized);
            localStorage.setItem(STORAGE_KEY_PREFIX, serialized);
          } catch {}
        }
      }
    } catch (err) {
      console.warn('[SectionVisibility] Could not load preferences:', err);
    }
  }
}

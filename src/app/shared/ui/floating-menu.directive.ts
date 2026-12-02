import {
  Directive,
  ElementRef,
  EmbeddedViewRef,
  HostListener,
  NgZone,
  OnDestroy,
  Renderer2,
  TemplateRef,
  ViewContainerRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  FloatingMenuPlacement,
  FloatingPositionResult,
  computeFloatingPosition,
} from './floating-position.util';

export type { FloatingMenuPlacement, FloatingPositionResult };

/**
 * Viewport-aware floating menu trigger directive.
 * Projects a TemplateRef or attaches an HTMLElement directly into document.body
 * with `position: fixed` and `z-index: 999990`, preventing clipping inside
 * `overflow: hidden` containers and automatically flipping/clamping within
 * an 8px viewport margin.
 */
@Directive({
  selector: '[appFloatingMenu], [floatingMenuTrigger]',
  exportAs: 'appFloatingMenu, floatingMenu',
  standalone: true,
})
export class FloatingMenuTriggerDirective implements OnDestroy {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly renderer = inject(Renderer2);
  private readonly ngZone = inject(NgZone);
  private readonly vcr = inject(ViewContainerRef);
  private readonly document = inject(DOCUMENT);

  /** Target menu TemplateRef or HTMLElement bound via [appFloatingMenu]. */
  readonly appFloatingMenu = input<TemplateRef<unknown> | HTMLElement | null>(null);

  /** Alias target menu bound via [floatingMenuTrigger]. */
  readonly floatingMenuTrigger = input<TemplateRef<unknown> | HTMLElement | null>(null);

  /** Preferred placement relative to the trigger element. */
  readonly menuPlacement = input<FloatingMenuPlacement>('bottom-start');

  /** Vertical gap in pixels between trigger and floating menu. */
  readonly menuOffset = input<number>(6);

  /** Minimum margin in pixels from any viewport edge. */
  readonly viewportMargin = input<number>(8);

  /** Match or exceed the trigger element's width. */
  readonly matchTriggerWidth = input<boolean>(false);

  /** Disable opening the floating menu when true. */
  readonly menuDisabled = input<boolean>(false);

  /** Close automatically when clicking anywhere inside the menu surface. */
  readonly closeOnMenuClick = input<boolean>(false);

  /** Optional extra context properties merged into TemplateRef view context. */
  readonly menuContext = input<Record<string, unknown>>({});

  /** Optional CSS class(es) applied to the portal wrapper in document.body. */
  readonly portalClass = input<string>('');

  readonly menuOpened = output<void>();
  readonly menuClosed = output<void>();
  readonly openChange = output<boolean>();

  private readonly _isOpen = signal<boolean>(false);
  /** Reactive open state signal. */
  readonly isOpen = this._isOpen.asReadonly();

  private readonly menuTarget = computed(
    () => this.appFloatingMenu() ?? this.floatingMenuTrigger()
  );

  private static readonly openInstances = new Set<FloatingMenuTriggerDirective>();

  private portalEl: HTMLElement | null = null;
  private embeddedView: EmbeddedViewRef<unknown> | null = null;
  private attachedEl: HTMLElement | null = null;
  private originalParent: Node | null = null;
  private originalAnchor: Comment | null = null;

  private docClickUnlisten: (() => void) | null = null;
  private docKeydownUnlisten: (() => void) | null = null;
  private scrollUnlisten: (() => void) | null = null;
  private resizeUnlisten: (() => void) | null = null;
  private portalClickUnlisten: (() => void) | null = null;
  private clickBindTimer: ReturnType<typeof setTimeout> | null = null;
  private rafId: number | null = null;

  /** Closes every open FloatingMenuTriggerDirective instance across the app. */
  static closeAll(): void {
    for (const instance of [...FloatingMenuTriggerDirective.openInstances]) {
      instance.close();
    }
  }

  /** Convenience instance method forwarding to FloatingMenuTriggerDirective.closeAll(). */
  closeAll(): void {
    FloatingMenuTriggerDirective.closeAll();
  }

  @HostListener('click', ['$event'])
  onHostClick(event: MouseEvent): void {
    if (this.menuDisabled()) return;
    event.preventDefault();
    event.stopPropagation();
    this.toggle();
  }

  @HostListener('keydown', ['$event'])
  onHostKeydown(event: KeyboardEvent): void {
    if (this.menuDisabled()) return;
    if (event.key === 'Escape' && this._isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    } else if (event.key === 'ArrowDown' && !this._isOpen()) {
      event.preventDefault();
      this.open();
    }
  }

  toggle(): void {
    if (this._isOpen()) {
      this.close();
    } else {
      this.open();
    }
  }

  open(): void {
    if (this._isOpen() || this.menuDisabled()) return;

    const target = this.menuTarget();
    if (!target) return;

    const hostEl = this.el.nativeElement;

    // Close other open menus unless this trigger lives inside an already-open parent menu
    for (const instance of [...FloatingMenuTriggerDirective.openInstances]) {
      if (instance !== this && !instance.containsElement(hostEl)) {
        instance.close();
      }
    }

    const portal = this.renderer.createElement('div') as HTMLElement;
    this.renderer.addClass(portal, 'floating-menu-portal');
    const customClasses = this.portalClass()
      .split(/\s+/)
      .map((c) => c.trim())
      .filter(Boolean);
    for (const cls of customClasses) {
      this.renderer.addClass(portal, cls);
    }

    portal.style.position = 'fixed';
    portal.style.zIndex = '999990';
    portal.style.top = '0px';
    portal.style.left = '0px';
    portal.style.visibility = 'hidden';

    if (target instanceof TemplateRef) {
      const context: Record<string, unknown> = {
        ...this.menuContext(),
        $implicit: this,
        close: () => this.close(),
      };
      this.embeddedView = this.vcr.createEmbeddedView(target, context);
      this.embeddedView.detectChanges();
      for (const rootNode of this.embeddedView.rootNodes) {
        this.renderer.appendChild(portal, rootNode);
      }
    } else {
      this.attachedEl = target;
      this.originalParent = target.parentNode;
      if (this.originalParent) {
        this.originalAnchor = this.document.createComment('floating-menu-anchor');
        this.originalParent.insertBefore(this.originalAnchor, target);
      }
      target.hidden = false;
      this.renderer.appendChild(portal, target);
    }

    this.portalEl = portal;
    this.document.body.appendChild(portal);

    FloatingMenuTriggerDirective.openInstances.add(this);
    this._isOpen.set(true);
    this.renderer.setAttribute(hostEl, 'aria-expanded', 'true');
    if (!hostEl.hasAttribute('aria-haspopup')) {
      this.renderer.setAttribute(hostEl, 'aria-haspopup', 'menu');
    }
    this.renderer.addClass(hostEl, 'is-menu-open');

    this.reposition();
    portal.style.visibility = 'visible';

    if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        if (this._isOpen()) {
          this.reposition();
        }
      });
    }

    this.bindGlobalListeners();
    this.menuOpened.emit();
    this.openChange.emit(true);
  }

  close(): void {
    if (!this._isOpen()) return;

    this._isOpen.set(false);
    FloatingMenuTriggerDirective.openInstances.delete(this);

    if (this.clickBindTimer !== null) {
      clearTimeout(this.clickBindTimer);
      this.clickBindTimer = null;
    }
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.unbindGlobalListeners();

    const hostEl = this.el.nativeElement;
    this.renderer.setAttribute(hostEl, 'aria-expanded', 'false');
    this.renderer.removeClass(hostEl, 'is-menu-open');

    if (this.embeddedView) {
      this.embeddedView.destroy();
      this.embeddedView = null;
    }

    if (this.attachedEl) {
      if (this.originalParent && this.originalAnchor?.parentNode === this.originalParent) {
        this.originalParent.insertBefore(this.attachedEl, this.originalAnchor);
        this.originalParent.removeChild(this.originalAnchor);
      } else if (this.originalParent) {
        this.originalParent.appendChild(this.attachedEl);
      }
      this.attachedEl = null;
      this.originalParent = null;
      this.originalAnchor = null;
    }

    if (this.portalEl?.parentNode) {
      this.portalEl.parentNode.removeChild(this.portalEl);
    }
    this.portalEl = null;

    this.menuClosed.emit();
    this.openChange.emit(false);
  }

  reposition(): void {
    if (!this.portalEl) return;

    const hostEl = this.el.nativeElement;
    const triggerRect = hostEl.getBoundingClientRect();

    if (triggerRect.width === 0 && triggerRect.height === 0) {
      this.close();
      return;
    }

    const margin = Math.max(0, this.viewportMargin());
    const maxAllowedW = Math.max(100, window.innerWidth - margin * 2);

    if (this.matchTriggerWidth()) {
      const targetMinWidth = Math.min(Math.round(triggerRect.width), maxAllowedW);
      this.portalEl.style.minWidth = `${targetMinWidth}px`;
    } else {
      this.portalEl.style.minWidth = '';
    }

    this.portalEl.style.maxWidth = `${maxAllowedW}px`;
    this.portalEl.style.maxHeight = `${Math.max(120, window.innerHeight - margin * 2)}px`;

    const menuRect = this.portalEl.getBoundingClientRect();
    const pos = computeFloatingPosition({
      triggerRect,
      menuSize: { width: menuRect.width, height: menuRect.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      placement: this.menuPlacement(),
      offset: this.menuOffset(),
      margin,
    });

    this.portalEl.style.position = 'fixed';
    this.portalEl.style.zIndex = '999990';
    this.portalEl.style.top = `${pos.top}px`;
    this.portalEl.style.left = `${pos.left}px`;
    this.portalEl.style.maxWidth = `${pos.maxWidth}px`;
    this.portalEl.style.maxHeight = `${pos.maxHeight}px`;
    this.portalEl.style.transformOrigin = pos.transformOrigin;
    this.portalEl.setAttribute('data-placement', `${pos.placementY}-${pos.placementX}`);
  }

  containsElement(node: Node | null): boolean {
    return !!(node && this.portalEl && this.portalEl.contains(node));
  }

  private bindGlobalListeners(): void {
    const hostEl = this.el.nativeElement;

    this.ngZone.runOutsideAngular(() => {
      this.portalClickUnlisten = this.renderer.listen(
        this.portalEl!,
        'click',
        (event: MouseEvent) => {
          const target = event.target as HTMLElement | null;
          if (
            this.closeOnMenuClick() ||
            target?.closest?.('[data-floating-menu-close]')
          ) {
            this.ngZone.run(() => this.close());
          }
        }
      );

      this.docKeydownUnlisten = this.renderer.listen(
        this.document,
        'keydown',
        (event: KeyboardEvent) => {
          if (event.key === 'Escape' && this._isOpen()) {
            event.preventDefault();
            event.stopPropagation();
            this.ngZone.run(() => {
              this.close();
              hostEl.focus?.();
            });
          }
        }
      );

      this.resizeUnlisten = this.renderer.listen('window', 'resize', () => {
        if (this._isOpen()) {
          this.ngZone.run(() => this.close());
        }
      });

      this.scrollUnlisten = this.renderer.listen(
        'window',
        'scroll',
        (event: Event) => {
          if (!this._isOpen() || !this.portalEl) return;
          const target = event.target as Node | null;
          // Ignore scrolling inside the portal itself; close on any external scroll
          if (target && (target === this.portalEl || this.portalEl.contains(target))) {
            return;
          }
          this.ngZone.run(() => this.close());
        },
        { capture: true, passive: true }
      );

      // Defer outside-click listener one tick so the opening click never immediately closes
      this.clickBindTimer = setTimeout(() => {
        this.clickBindTimer = null;
        if (!this._isOpen()) return;
        this.docClickUnlisten = this.renderer.listen(
          this.document,
          'click',
          (event: MouseEvent) => {
            if (!this._isOpen()) return;
            const path =
              typeof event.composedPath === 'function' ? event.composedPath() : [];
            const target = event.target as Node | null;
            const insideTrigger =
              path.includes(hostEl) || (!!target && hostEl.contains(target));
            const insidePortal =
              (!!this.portalEl && path.includes(this.portalEl)) ||
              (!!target && !!this.portalEl && this.portalEl.contains(target));

            if (!insideTrigger && !insidePortal) {
              this.ngZone.run(() => this.close());
            }
          }
        );
      }, 0);
    });
  }

  private unbindGlobalListeners(): void {
    this.docClickUnlisten?.();
    this.docClickUnlisten = null;

    this.docKeydownUnlisten?.();
    this.docKeydownUnlisten = null;

    this.scrollUnlisten?.();
    this.scrollUnlisten = null;

    this.resizeUnlisten?.();
    this.resizeUnlisten = null;

    this.portalClickUnlisten?.();
    this.portalClickUnlisten = null;
  }

  ngOnDestroy(): void {
    this.close();
  }
}

import { Component, DestroyRef, inject, signal, ElementRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Meta, Title } from '@angular/platform-browser';

import { PwaService } from '../../services/pwa.service';
import { ThemeService } from '../../services/theme.service';

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './landing.component.html',
  styleUrl: './landing.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingComponent {
  private meta = inject(Meta);
  private title = inject(Title);
  private destroyRef = inject(DestroyRef);

  private el = inject(ElementRef);
  public pwaService = inject(PwaService);
  public themeService = inject(ThemeService);

  phrases = ['Wealth', 'Web', 'We'];
  currentPhrase = signal('');
  private phraseIndex = 0;
  private charIndex = 0;
  private isDeleting = false;
  private destroyed = false;
  private typeTimer: ReturnType<typeof setTimeout> | null = null;
  private observerTimer: ReturnType<typeof setTimeout> | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private scrollHandler: (() => void) | null = null;

  constructor() {
    const name = this.pwaService.appName();
    this.title.setTitle(`${name} | High-Precision Financial Dashboard`);
    this.meta.updateTag({
      name: 'description',
      content: `${name} is a minimalist, high-precision financial dashboard for tracking expenses, investments, and net worth with secure portfolio analytics and budget planning.`,
    });
    this.meta.updateTag({
      name: 'keywords',
      content: `${name}, personal finance tracker, expense tracker, net worth dashboard, portfolio management, budget planning, investment analytics`,
    });
    this.meta.updateTag({
      property: 'og:title',
      content: `${name} | Financial Dashboard & Portfolio Tracker`,
    });
    this.meta.updateTag({
      property: 'og:description',
      content: 'A high-precision financial dashboard for tracking spending, investments, and net worth with secure analytics.',
    });
    this.meta.updateTag({ property: 'og:type', content: 'website' });

    // Start Typewriter
    this.type();

    // Smooth scroll handling for active state & animations
    if (typeof window !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            const target = entry.target as HTMLElement;
            target.classList.add('visible');
            target.classList.remove('animate-trigger');

            if (target.classList.contains('solutions-section')) {
              target.querySelectorAll('.solution-card').forEach(card => {
                (card as HTMLElement).classList.add('visible');
                (card as HTMLElement).classList.remove('animate-trigger');
              });
            }
          }
        });
      }, { threshold: 0.1 });

      // Observe segments
      this.observerTimer = setTimeout(() => {
        if (this.destroyed) return;
        const sections = ['about', 'solutions'];
        sections.forEach(id => {
          const sectionEl = document.getElementById(id);
          if (sectionEl) {
            sectionEl.classList.add('animate-trigger');
            sectionEl.querySelectorAll('.solution-card').forEach(card => card.classList.add('animate-trigger'));
            this.intersectionObserver?.observe(sectionEl);
          }
        });
      }, 500);

      this.initScrollTracking();
    }

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      if (this.typeTimer !== null) {
        clearTimeout(this.typeTimer);
        this.typeTimer = null;
      }
      if (this.observerTimer !== null) {
        clearTimeout(this.observerTimer);
        this.observerTimer = null;
      }
      if (this.intersectionObserver) {
        this.intersectionObserver.disconnect();
        this.intersectionObserver = null;
      }
      if (this.scrollHandler) {
        this.el.nativeElement?.removeEventListener('scroll', this.scrollHandler);
        this.scrollHandler = null;
      }
    });
  }

  private initScrollTracking() {
    const scrollContainer = this.el.nativeElement;

    this.scrollHandler = () => {
      // Active link tracking
      const sections = ['about', 'solutions'];
      let activeSectionId = '';
      sections.forEach(id => {
        const section = document.getElementById(id);
        if (section) {
          const rect = section.getBoundingClientRect();
          // Adjust threshold for active state
          if (rect.top <= scrollContainer.clientHeight / 2 && rect.bottom >= 0) {
            activeSectionId = id;
          }
        }
      });

      document.querySelectorAll('.nav-link').forEach(link => {
        link.classList.remove('active');
        const text = link.textContent?.toLowerCase() || '';
        if (activeSectionId && text.includes(activeSectionId)) {
          link.classList.add('active');
        }
      });
    };

    scrollContainer.addEventListener('scroll', this.scrollHandler, { passive: true });
  }

  scrollToTop() {
    this.el.nativeElement.scrollTo({ top: 0, behavior: 'smooth' });
  }

  scrollToSection(id: string, event?: Event) {
    event?.preventDefault();
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  private type() {
    if (this.destroyed) return;
    const fullPhrase = this.phrases[this.phraseIndex % this.phrases.length];

    if (this.isDeleting) {
      this.currentPhrase.set(fullPhrase.substring(0, this.charIndex - 1));
      this.charIndex--;
    } else {
      this.currentPhrase.set(fullPhrase.substring(0, this.charIndex + 1));
      this.charIndex++;
    }

    let typeSpeed = 150;

    if (this.isDeleting) {
      typeSpeed /= 2;
    }

    if (!this.isDeleting && this.charIndex === fullPhrase.length) {
      typeSpeed = 2000;
      this.isDeleting = true;
    } else if (this.isDeleting && this.charIndex === 0) {
      this.isDeleting = false;
      this.phraseIndex++;
      typeSpeed = 500;
    }

    this.typeTimer = setTimeout(() => this.type(), typeSpeed);
  }
}

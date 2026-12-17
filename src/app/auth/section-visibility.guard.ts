import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { SectionVisibilityService } from '../services/section-visibility.service';
import { AppSectionId } from '../shared/utils/section-visibility.util';

export const sectionVisibilityGuard: CanActivateFn = (route) => {
  const sectionId = route.data?.['section'] as AppSectionId | undefined;
  if (!sectionId) return true;

  const visibility = inject(SectionVisibilityService);
  if (visibility.isVisible(sectionId)) {
    return true;
  }

  return inject(Router).createUrlTree(['/app/dashboard']);
};

import { isDevMode } from '@angular/core';
import { CanActivateFn, CanMatchFn } from '@angular/router';

export function isLocalDevHost(): boolean {
  if (isDevMode()) return true;
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

export const devLocalhostMatchGuard: CanMatchFn = () => isLocalDevHost();
export const devLocalhostGuard: CanActivateFn = () => isLocalDevHost();

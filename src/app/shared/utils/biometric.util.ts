export interface MobileDetectionInput {
  userAgent?: string;
  userAgentDataMobile?: boolean;
  hasCoarsePointer?: boolean;
  maxTouchPoints?: number;
  viewportWidth?: number;
}

export interface AutoPromptCheckState {
  isLocked: boolean;
  isAvailable: boolean;
  isEnabled: boolean;
  isPrompting: boolean;
  isVerifying: boolean;
  showForgotModal: boolean;
  autoPromptAttempted: boolean;
  isDocumentVisible: boolean;
  isDocumentFocused: boolean;
}

const MOBILE_UA_REGEX = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i;

/**
 * Detects whether the current browser environment is a mobile or tablet touch device.
 */
export function isMobileBrowserDevice(input?: MobileDetectionInput): boolean {
  if (input) {
    if (input.userAgentDataMobile === true) return true;
    if (input.userAgent && MOBILE_UA_REGEX.test(input.userAgent)) return true;
    const width = input.viewportWidth ?? 1280;
    const touchCapable = (input.maxTouchPoints ?? 0) > 0 || input.hasCoarsePointer === true;
    return touchCapable && width <= 1024;
  }

  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return false;
  }

  const uaDataMobile = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile;
  const hasCoarsePointer = typeof window.matchMedia === 'function'
    ? window.matchMedia('(pointer: coarse)').matches
    : false;

  return isMobileBrowserDevice({
    userAgent: navigator.userAgent,
    userAgentDataMobile: uaDataMobile,
    hasCoarsePointer,
    maxTouchPoints: navigator.maxTouchPoints,
    viewportWidth: window.innerWidth,
  });
}

/**
 * Determines whether the biometric prompt should automatically trigger for the active lock screen.
 */
export function shouldAutoPromptBiometric(state: AutoPromptCheckState): boolean {
  return (
    state.isLocked &&
    state.isAvailable &&
    state.isEnabled &&
    !state.isPrompting &&
    !state.isVerifying &&
    !state.showForgotModal &&
    !state.autoPromptAttempted &&
    state.isDocumentVisible &&
    state.isDocumentFocused
  );
}

/**
 * Identifies when a mobile browser immediately rejected an un-gestured WebAuthn call
 * due to missing transient user activation rather than the user dismissing the prompt.
 */
export function isGestureBlockedWebAuthnError(
  errorName: string | undefined,
  hadUserActivation: boolean,
  elapsedMs: number
): boolean {
  if (hadUserActivation) return false;
  if (errorName !== 'NotAllowedError' && errorName !== 'SecurityError') return false;
  return elapsedMs >= 0 && elapsedMs < 350;
}

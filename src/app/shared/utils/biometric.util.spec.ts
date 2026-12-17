import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isGestureBlockedWebAuthnError,
  isMobileBrowserDevice,
  shouldAutoPromptBiometric,
} from './biometric.util.ts';

describe('biometric.util', () => {
  describe('isMobileBrowserDevice', () => {
    it('detects mobile via userAgentData.mobile or mobile user agent string', () => {
      assert.equal(isMobileBrowserDevice({ userAgentDataMobile: true }), true);
      assert.equal(
        isMobileBrowserDevice({
          userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36',
          viewportWidth: 412,
        }),
        true
      );
      assert.equal(
        isMobileBrowserDevice({
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)',
          viewportWidth: 390,
        }),
        true
      );
    });

    it('detects coarse touch devices within mobile/tablet widths', () => {
      assert.equal(
        isMobileBrowserDevice({
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
          hasCoarsePointer: true,
          maxTouchPoints: 5,
          viewportWidth: 820,
        }),
        true
      );
    });

    it('returns false for desktop browsers', () => {
      assert.equal(
        isMobileBrowserDevice({
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0',
          userAgentDataMobile: false,
          hasCoarsePointer: false,
          maxTouchPoints: 0,
          viewportWidth: 1440,
        }),
        false
      );
    });
  });

  describe('shouldAutoPromptBiometric', () => {
    const baseState = {
      isLocked: true,
      isAvailable: true,
      isEnabled: true,
      isPrompting: false,
      isVerifying: false,
      showForgotModal: false,
      autoPromptAttempted: false,
      isDocumentVisible: true,
      isDocumentFocused: true,
    };

    it('returns true only when locked, enabled, available, visible, focused, and not yet attempted', () => {
      assert.equal(shouldAutoPromptBiometric(baseState), true);
      assert.equal(shouldAutoPromptBiometric({ ...baseState, isAvailable: false }), false);
      assert.equal(shouldAutoPromptBiometric({ ...baseState, isEnabled: false }), false);
      assert.equal(shouldAutoPromptBiometric({ ...baseState, autoPromptAttempted: true }), false);
      assert.equal(shouldAutoPromptBiometric({ ...baseState, isDocumentVisible: false }), false);
      assert.equal(shouldAutoPromptBiometric({ ...baseState, isDocumentFocused: false }), false);
      assert.equal(shouldAutoPromptBiometric({ ...baseState, showForgotModal: true }), false);
    });
  });

  describe('isGestureBlockedWebAuthnError', () => {
    it('flags fast un-gestured NotAllowedError/SecurityError rejections as requiring a tap gesture', () => {
      assert.equal(isGestureBlockedWebAuthnError('NotAllowedError', false, 45), true);
      assert.equal(isGestureBlockedWebAuthnError('SecurityError', false, 120), true);
    });

    it('treats explicit dismissals or gestured errors normally without misclassifying as gesture blocks', () => {
      assert.equal(isGestureBlockedWebAuthnError('NotAllowedError', true, 40), false);
      assert.equal(isGestureBlockedWebAuthnError('NotAllowedError', false, 900), false);
      assert.equal(isGestureBlockedWebAuthnError('AbortError', false, 40), false);
    });
  });
});

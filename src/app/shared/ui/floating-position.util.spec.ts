import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeFloatingPosition } from './floating-position.util.ts';

describe('computeFloatingPosition', () => {
  it('opens below and start-aligned when ample space exists', () => {
    const pos = computeFloatingPosition({
      triggerRect: { top: 100, left: 40, right: 140, bottom: 136, width: 100, height: 36 },
      menuSize: { width: 200, height: 180 },
      viewport: { width: 1280, height: 800 },
      placement: 'bottom-start',
    });

    assert.equal(pos.placementY, 'bottom');
    assert.equal(pos.placementX, 'start');
    assert.equal(pos.top, 142);
    assert.equal(pos.left, 40);
    assert.equal(pos.transformOrigin, 'top left');
  });

  it('flips upward when bottom space is insufficient and top space is larger', () => {
    const pos = computeFloatingPosition({
      triggerRect: { top: 680, left: 40, right: 140, bottom: 716, width: 100, height: 36 },
      menuSize: { width: 200, height: 220 },
      viewport: { width: 1280, height: 760 },
      placement: 'bottom-start',
    });

    assert.equal(pos.placementY, 'top');
    assert.equal(pos.top, 680 - 220 - 6);
    assert.equal(pos.transformOrigin, 'bottom left');
  });

  it('clamps right-aligned menu within 8px viewport margin on 360px mobile', () => {
    const posNearLeft = computeFloatingPosition({
      triggerRect: { top: 56, left: 300, right: 344, bottom: 92, width: 44, height: 36 },
      menuSize: { width: 340, height: 260 },
      viewport: { width: 360, height: 740 },
      placement: 'bottom-end',
      margin: 8,
    });

    // 344 - 340 = 4 -> clamped up to margin 8
    assert.equal(posNearLeft.left, 8);
    assert.ok(posNearLeft.left + 340 <= 360 - 8);

    const posNearRight = computeFloatingPosition({
      triggerRect: { top: 56, left: 316, right: 356, bottom: 92, width: 40, height: 36 },
      menuSize: { width: 340, height: 260 },
      viewport: { width: 360, height: 740 },
      placement: 'bottom-end',
      margin: 8,
    });

    // 356 - 340 = 16 -> clamped down to 360 - 340 - 8 = 12
    assert.equal(posNearRight.left, 12);
    assert.ok(posNearRight.left >= 8);
    assert.ok(posNearRight.left + 340 <= 360 - 8);
  });

  it('clamps oversized menu width to viewport minus 16px margin', () => {
    const pos = computeFloatingPosition({
      triggerRect: { top: 20, left: 10, right: 50, bottom: 56, width: 40, height: 36 },
      menuSize: { width: 420, height: 180 },
      viewport: { width: 360, height: 740 },
      placement: 'bottom-start',
      margin: 8,
    });

    assert.equal(pos.left, 8);
    assert.equal(pos.maxWidth, 344);
  });

  it('flips start-aligned menu to end-aligned near right edge when room exists on left', () => {
    const pos = computeFloatingPosition({
      triggerRect: { top: 100, left: 1180, right: 1240, bottom: 136, width: 60, height: 36 },
      menuSize: { width: 180, height: 160 },
      viewport: { width: 1280, height: 800 },
      placement: 'bottom-start',
      margin: 8,
    });

    assert.equal(pos.placementX, 'end');
    assert.equal(pos.left, 1240 - 180);
    assert.equal(pos.transformOrigin, 'top right');
  });
});

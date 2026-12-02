export type FloatingMenuPlacement =
  | 'bottom-start'
  | 'bottom-end'
  | 'top-start'
  | 'top-end'
  | 'auto';

export interface FloatingRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface FloatingSize {
  width: number;
  height: number;
}

export interface FloatingPositionParams {
  triggerRect: FloatingRect;
  menuSize: FloatingSize;
  viewport: FloatingSize;
  placement?: FloatingMenuPlacement;
  offset?: number;
  margin?: number;
}

export interface FloatingPositionResult {
  top: number;
  left: number;
  maxWidth: number;
  maxHeight: number;
  placementY: 'top' | 'bottom';
  placementX: 'start' | 'end';
  transformOrigin: string;
}

/**
 * Computes viewport-aware fixed coordinates for a floating menu portal.
 * Automatically flips top/bottom and shifts/flips left/right within the configured margin.
 */
export function computeFloatingPosition(
  params: FloatingPositionParams
): FloatingPositionResult {
  const {
    triggerRect,
    menuSize,
    viewport,
    placement = 'bottom-start',
    offset = 6,
    margin = 8,
  } = params;

  const vw = Math.max(viewport.width, margin * 2 + 100);
  const vh = Math.max(viewport.height, margin * 2 + 100);

  const maxWidth = Math.max(100, vw - margin * 2);
  const maxAvailableHeight = Math.max(120, vh - margin * 2);

  const effectiveW = Math.min(Math.max(0, menuSize.width), maxWidth);
  const effectiveH = Math.min(Math.max(0, menuSize.height), maxAvailableHeight);

  const spaceBelow = vh - triggerRect.bottom - margin - offset;
  const spaceAbove = triggerRect.top - margin - offset;

  const prefersTop = placement.startsWith('top');
  let placementY: 'top' | 'bottom';

  if (prefersTop) {
    placementY =
      spaceAbove < effectiveH && spaceBelow > spaceAbove ? 'bottom' : 'top';
  } else {
    placementY =
      spaceBelow < effectiveH && spaceAbove > spaceBelow ? 'top' : 'bottom';
  }

  const rawTop =
    placementY === 'top'
      ? triggerRect.top - effectiveH - offset
      : triggerRect.bottom + offset;

  const maxTop = Math.max(margin, vh - effectiveH - margin);
  const top = Math.round(Math.max(margin, Math.min(rawTop, maxTop)));

  const prefersEnd = placement.endsWith('-end');
  let placementX: 'start' | 'end' = prefersEnd ? 'end' : 'start';
  let rawLeft: number;

  if (prefersEnd) {
    rawLeft = triggerRect.right - effectiveW;
    if (rawLeft < margin && triggerRect.left + effectiveW <= vw - margin) {
      rawLeft = triggerRect.left;
      placementX = 'start';
    }
  } else {
    rawLeft = triggerRect.left;
    if (
      rawLeft + effectiveW > vw - margin &&
      triggerRect.right - effectiveW >= margin
    ) {
      rawLeft = triggerRect.right - effectiveW;
      placementX = 'end';
    }
  }

  const maxLeft = Math.max(margin, vw - effectiveW - margin);
  const left = Math.round(Math.max(margin, Math.min(rawLeft, maxLeft)));

  const chosenSideSpace = placementY === 'top' ? spaceAbove : spaceBelow;
  const maxHeight =
    menuSize.height > chosenSideSpace
      ? Math.max(120, Math.min(maxAvailableHeight, Math.max(spaceAbove, spaceBelow, 120)))
      : maxAvailableHeight;

  const originY = placementY === 'top' ? 'bottom' : 'top';
  const originX = placementX === 'end' ? 'right' : 'left';

  return {
    top,
    left,
    maxWidth: Math.round(maxWidth),
    maxHeight: Math.round(maxHeight),
    placementY,
    placementX,
    transformOrigin: `${originY} ${originX}`,
  };
}

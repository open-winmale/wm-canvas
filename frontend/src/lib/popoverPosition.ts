export interface AnchorRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export function computeMenuPosition(
  anchorRect: AnchorRect,
  menuH: number,
  width: number,
  viewportW: number,
  viewportH: number,
  align: 'left' | 'right' = 'right',
): { top: number; left: number } {
  const leftRaw = align === 'right' ? anchorRect.right - width : anchorRect.left;
  const left = Math.max(8, Math.min(viewportW - width - 8, leftRaw));
  const spaceBelow = viewportH - anchorRect.bottom;
  let top: number;
  if (spaceBelow < menuH + 12) {
    top = Math.max(8, anchorRect.top - menuH - 8);
  } else {
    top = Math.max(8, Math.min(anchorRect.bottom + 6, viewportH - menuH - 8));
  }
  return { top, left };
}

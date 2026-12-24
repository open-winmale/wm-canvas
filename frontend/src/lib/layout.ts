import type { Layout } from 'react-grid-layout';
import type { Placement } from '../types/domain';

export function placementsToLayout(placements: Placement[]): Layout {
  return placements.map((p) => ({
    i: p.id,
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h,
    minW: p.minW ?? 1,
    minH: p.minH ?? 1,
    static: !!p.locked,
  }));
}

export function layoutToPlacements(placements: Placement[], layout: Layout): Placement[] {
  const map = new Map(layout.map((it) => [it.i, it]));
  return placements.map((p) => {
    const it = map.get(p.id);
    if (!it) return p;
    return {
      ...p,
      x: it.x,
      y: it.y,
      w: it.w,
      h: it.h,
      minW: it.minW ?? p.minW ?? 1,
      minH: it.minH ?? p.minH ?? 1,
      locked: it.static ?? p.locked,
    };
  });
}

export function sameLayout(a: Layout, b: Layout): boolean {
  if (a.length !== b.length) return false;
  const bm = new Map(b.map((it) => [it.i, it]));
  for (const x of a) {
    const y = bm.get(x.i);
    if (!y) return false;
    if (x.x !== y.x || x.y !== y.y || x.w !== y.w || x.h !== y.h) return false;
  }
  return true;
}

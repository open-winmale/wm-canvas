export interface ElementRectInfo {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementCandidateInfo {
  tagName: string;
  id: string;
  classes: string[];
  role: string;
  type: string;
  text: string;
  value?: string;
  disabled: boolean;
  dataAttrs: Record<string, string>;
  rect: ElementRectInfo;
  cssSelector: string;
  shortSelector: string;
  xpath: string;
  placementId?: string;
  cardName?: string;
  insideIframe?: boolean;
}

export interface ElementContextMeta {
  pageTitle: string;
  pageUrl: string;
  capturedAt: string;
  viewportWidth: number;
  viewportHeight: number;
  dpr: number;
  comment?: string;
  index?: number;
}

export interface ElementChipItem {
  id: string;
  kind?: 'card' | 'element';
  label: string;
  info: ElementCandidateInfo;
  comment: string;
  createdAt: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function cssEscapeIdent(value: string): string {
  const cssObj = (globalThis as any).CSS;
  if (cssObj && typeof cssObj.escape === 'function') return cssObj.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

function isStableIdent(id: string): boolean {
  return !!id && id.length <= 64 && !/^[\d\w]{20,}$/.test(id.replace(/-/g, ''));
}

function sameTagIndex(el: Element): { index: number; total: number } {
  const parent = el.parentElement;
  if (!parent) return { index: 1, total: 1 };
  const siblings = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
  return { index: siblings.indexOf(el) + 1, total: siblings.length };
}

export function buildShortSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (tag === 'html') return 'html';
  const testId = el.getAttribute('data-testid');
  if (testId) return `${tag}[data-testid="${testId}"]`;
  const classes = Array.from(el.classList || []).filter(Boolean).slice(0, 3);
  const clsPart = classes.map((c) => `.${cssEscapeIdent(c)}`).join('');
  return `${tag}${clsPart}`;
}

export function buildCssSelector(el: Element): string {
  const doc = el.ownerDocument || document;
  if (el === doc.documentElement) return 'html';
  const parts: string[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur && cur.nodeType === 1 && depth < 9) {
    const tag = cur.tagName.toLowerCase();
    if (tag === 'html') {
      parts.unshift('html');
      break;
    }
    let seg = tag;
    const id = cur.getAttribute('id') || '';
    if (isStableIdent(id)) {
      const idSel = `#${cssEscapeIdent(id)}`;
      try {
        if (doc.querySelectorAll(idSel).length === 1) {
          parts.unshift(`${tag}${idSel}`);
          break;
        }
      } catch {}
    }
    const testId = cur.getAttribute('data-testid');
    const placementId = cur.getAttribute('data-placement-id');
    if (testId && testId.length <= 80) {
      seg += `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
    } else if (placementId && placementId.length <= 80) {
      seg += `[data-placement-id="${placementId.replace(/"/g, '\\"')}"]`;
    } else {
      const classes = Array.from(cur.classList || []).filter((c) => c && c.length < 40).slice(0, 2);
      seg += classes.map((c) => `.${cssEscapeIdent(c)}`).join('');
    }
    parts.unshift(seg);
    try {
      const probe = parts.join(' > ');
      const matches = doc.querySelectorAll(probe);
      if (matches.length === 1 && matches[0] === el) return probe;
    } catch {}
    const { index, total } = sameTagIndex(cur);
    if (total > 1) parts[0] = `${parts[0]}:nth-of-type(${index})`;
    cur = cur.parentElement;
    depth++;
    if (cur && cur.tagName.toLowerCase() === 'body') {
      parts.unshift('body');
      break;
    }
  }
  const finalSel = parts.join(' > ') || el.tagName.toLowerCase();
  try {
    const matches = doc.querySelectorAll(finalSel);
    if (matches.length === 1) return finalSel;
  } catch {}
  return finalSel;
}

export function buildXPath(el: Element): string {
  const segs: string[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur && cur.nodeType === 1 && depth < 12) {
    const tag = cur.tagName.toLowerCase();
    const { index, total } = sameTagIndex(cur);
    segs.unshift(total > 1 ? `${tag}[${index}]` : tag);
    cur = cur.parentElement;
    depth++;
    if (cur && cur.tagName.toLowerCase() === 'html') {
      segs.unshift('html');
      break;
    }
  }
  return '/' + segs.join('/');
}

export function collectElementInfo(el: Element): ElementCandidateInfo {
  const r = el.getBoundingClientRect();
  const tagName = el.tagName.toLowerCase();
  const dataAttrs: Record<string, string> = {};
  for (const attr of Array.from(el.attributes || [])) {
    if (attr.name.startsWith('data-') && Object.keys(dataAttrs).length < 20) {
      dataAttrs[attr.name] = attr.value.length > 120 ? `${attr.value.slice(0, 120)}…` : attr.value;
    }
  }
  const placementIdAttr = el.getAttribute('data-placement-id')
    || el.closest?.('[data-placement-id]')?.getAttribute('data-placement-id')
    || undefined;
  const isMedia = tagName === 'svg' || tagName === 'canvas' || tagName === 'img' || tagName === 'path';
  const rawText = isMedia ? '' : (el.textContent || '');
  const text = rawText.replace(/\s+/g, ' ').trim().slice(0, 160);
  const value = 'value' in el && typeof (el as HTMLInputElement).value === 'string'
    ? (el as HTMLInputElement).value.slice(0, 120)
    : undefined;
  return {
    tagName,
    id: el.getAttribute('id') || '',
    classes: Array.from(el.classList || []).filter(Boolean).slice(0, 40),
    role: el.getAttribute('role') || '',
    type: el.getAttribute('type') || '',
    text,
    value: value || undefined,
    disabled: 'disabled' in el ? !!(el as HTMLButtonElement).disabled : false,
    dataAttrs,
    rect: { x: round2(r.left), y: round2(r.top), width: round2(r.width), height: round2(r.height) },
    cssSelector: buildCssSelector(el),
    shortSelector: buildShortSelector(el),
    xpath: buildXPath(el),
    placementId: placementIdAttr,
  };
}

const SVG_PART_TAGS = new Set(['path', 'g', 'rect', 'circle', 'line', 'polyline', 'polygon', 'ellipse', 'use', 'defs', 'clippath', 'tspan']);

export function resolvePickTarget(el: Element): Element {
  if (!el || el.nodeType !== 1) return el;
  const tag = el.tagName.toLowerCase();
  if (tag === 'svg' || SVG_PART_TAGS.has(tag)) {
    const interactive = el.closest('button, a, [role="button"], [role="menuitem"], input, select, textarea, label');
    if (interactive) return interactive;
  }
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) {
    const parent = el.parentElement;
    if (parent) {
      const pr = parent.getBoundingClientRect();
      if (pr.width >= 4 && pr.height >= 4) return parent;
    }
  }
  return el;
}

export function buildChipLabel(info: ElementCandidateInfo): string {
  const cleanClasses = info.classes
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith('hover:') && !c.startsWith('focus:') && c.length <= 24)
    .slice(0, 1);
  const suffix = cleanClasses.length ? `.${cleanClasses.join('.')}` : '';
  const label = `${info.tagName}${suffix}`;
  return label.length > 28 ? `${label.slice(0, 27)}…` : label;
}

export function formatElementContextText(info: ElementCandidateInfo, meta: ElementContextMeta): string {
  const dataList = Object.entries(info.dataAttrs).map(([k, v]) => `${k}="${v}"`).join(', ');
  const lines = [
    meta.index ? `[元素标注 #${meta.index}]` : '[元素标注]',
    `- 元素标签: ${info.tagName}${info.id ? `#${info.id}` : ''}${info.role ? ` (role=${info.role})` : ''}${info.type ? ` (type=${info.type})` : ''}`,
    `- CSS Selector: ${info.cssSelector}`,
    `- XPath: ${info.xpath}`,
  ];
  if (info.classes.length) lines.push(`- 类名: ${info.classes.join(' ')}`);
  lines.push(`- 几何位置: X=${info.rect.x}px, Y=${info.rect.y}px, 宽=${info.rect.width}px, 高=${info.rect.height}px`);
  if (info.text) lines.push(`- 文本摘要: "${info.text}"`);
  if (info.value !== undefined) lines.push(`- 当前值: "${info.value}"`);
  if (info.disabled) lines.push('- 状态: disabled');
  if (dataList) lines.push(`- data-* 属性: ${dataList}`);
  if (info.cardName || info.placementId) {
    lines.push(`- 所属卡片: ${info.cardName || '未知卡片'}${info.placementId ? ` (placementId=${info.placementId})` : ''}${info.insideIframe ? '，目标位于该卡片的沙箱 iframe 内部' : ''}`);
  }
  lines.push(`- 页面: ${meta.pageTitle} (${meta.pageUrl})`);
  lines.push(`- 捕获信息: ${meta.capturedAt} · 视口 ${meta.viewportWidth}×${meta.viewportHeight} · DPR ${meta.dpr}`);
  if (meta.comment && meta.comment.trim()) {
    lines.push(`- 我的修改批注: ${meta.comment.trim()}`);
  }
  return lines.join('\n');
}

export interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function overlapArea(a: BoxRect, b: BoxRect): number {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

export function computeSafeCardPos(
  target: BoxRect,
  cardW: number,
  cardH: number,
  viewportW: number,
  viewportH: number,
  avoidRects: BoxRect[] = [],
): { left: number; top: number } {
  const margin = 16;
  const gap = 12;
  const maxX = Math.max(margin, viewportW - cardW - margin);
  const maxY = Math.max(margin, viewportH - cardH - margin);
  const tBox: BoxRect = { left: target.left, top: target.top, width: target.width, height: target.height };
  const avoid = [tBox, ...avoidRects];

  const rawCandidates = [
    { left: target.left + target.width + gap, top: target.top },
    { left: target.left - cardW - gap, top: target.top },
    { left: target.left, top: target.top + target.height + gap },
    { left: target.left, top: target.top - cardH - gap },
  ];

  let best = { left: margin, top: margin };
  let bestScore = Number.POSITIVE_INFINITY;
  for (const c of rawCandidates) {
    const left = Math.min(Math.max(margin, c.left), maxX);
    const top = Math.min(Math.max(margin, c.top), maxY);
    const placed: BoxRect = { left, top, width: cardW, height: cardH };
    const overlap = overlapArea(placed, tBox) + avoidRects.reduce((sum, r) => sum + overlapArea(placed, r), 0);
    const dist = Math.hypot(left - c.left, top - c.top);
    const score = overlap * 1000 + dist;
    if (score < bestScore) {
      bestScore = score;
      best = { left, top };
    }
  }
  return { left: Math.round(best.left), top: Math.round(best.top) };
}

export function resolveCardShell(el: Element | null): Element | null {
  if (!el || el.nodeType !== 1) return null;
  return el.closest('[data-testid="grid-card"], .widget-card-shell');
}

function formatCardContext(chip: ElementChipItem, meta: Omit<ElementContextMeta, 'comment' | 'index'>, index?: number): string {
  const info = chip.info;
  const lines = [
    index ? `[引用卡片 #${index}]` : '[引用卡片]',
    `- 卡片名称: ${info.cardName || chip.label}`,
  ];
  if (info.placementId) lines.push(`- placementId: ${info.placementId}`);
  lines.push(`- 位置与尺寸: X=${info.rect.x}px, Y=${info.rect.y}px, 宽=${info.rect.width}px, 高=${info.rect.height}px`);
  if (chip.comment.trim()) lines.push(`- 我的修改批注: ${chip.comment.trim()}`);
  lines.push(`- 页面: ${meta.pageTitle} (${meta.pageUrl})`);
  return lines.join('\n');
}

export function buildElementChipsContext(chips: ElementChipItem[], meta: Omit<ElementContextMeta, 'comment' | 'index'>): string {
  if (!chips.length) return '';
  return chips.map((chip, idx) => {
    const itemIndex = chips.length > 1 ? idx + 1 : undefined;
    if (chip.kind === 'card') return formatCardContext(chip, meta, itemIndex);
    return formatElementContextText(chip.info, {
      ...meta,
      index: itemIndex,
      comment: chip.comment,
    });
  }).join('\n\n');
}

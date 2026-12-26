import type { ElementChipItem } from './elementPicker';

const chipMeta = new WeakMap<Element, ElementChipItem>();

export function getChipElementMeta(el: Element): ElementChipItem | undefined {
  return chipMeta.get(el);
}

function renderChipInner(chip: ElementChipItem): string {
  const dot = chip.comment ? '<span data-chip-dot="1" class="inline-block h-1.5 w-1.5 rounded-full bg-blue-500 shrink-0 ml-0.5"></span>' : '';
  return `<span class="max-w-[160px] truncate">${escapeHtmlText(chip.label)}</span>${dot}<span data-chip-remove="1" role="button" aria-label="移除标注" title="移除" class="ml-0.5 text-blue-400 hover:text-red-500 font-bold leading-none px-0.5 cursor-pointer">×</span>`;
}

function escapeHtmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function createChipNode(chip: ElementChipItem): HTMLSpanElement {
  const span = document.createElement('span');
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('data-chip-id', chip.id);
  span.setAttribute('data-testid', 'composer-inline-chip');
  span.className = 'inline-flex items-center gap-1 mx-0.5 px-2 py-0.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-medium align-middle leading-tight select-none cursor-pointer hover:bg-blue-100/80 transition-colors';
  span.title = chip.comment
    ? `批注：${chip.comment}\n点击编辑元素标注`
    : `选择器：${chip.info.cssSelector}\n点击编辑元素标注`;
  span.innerHTML = renderChipInner(chip);
  chipMeta.set(span, chip);
  return span;
}

export function updateChipNode(el: Element, chip: ElementChipItem) {
  chipMeta.set(el, chip);
  (el as HTMLElement).innerHTML = renderChipInner(chip);
  (el as HTMLElement).title = chip.comment
    ? `批注：${chip.comment}\n点击编辑元素标注`
    : `选择器：${chip.info.cssSelector}\n点击编辑元素标注`;
}

export function serializeComposerEditor(root: HTMLElement): { inlineText: string; chips: ElementChipItem[]; plainText: string } {
  const chips: ElementChipItem[] = [];
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    if (el.hasAttribute('data-skill-chip')) {
      return ' ';
    }
    if (el.hasAttribute('data-chip-id')) {
      const meta = chipMeta.get(el);
      if (!meta) return '';
      const idx = chips.push(meta);
      return `<ref_${idx}/>`;
    }
    if (el.tagName.toLowerCase() === 'br') return '\n';
    let inner = '';
    el.childNodes.forEach((c) => { inner += walk(c); });
    const tag = el.tagName.toLowerCase();
    if (tag === 'div' || tag === 'p') {
      return inner + '\n';
    }
    return inner;
  };
  let text = '';
  root.childNodes.forEach((c) => {
    const s = walk(c);
    const isBlock = c.nodeType === Node.ELEMENT_NODE && ['div', 'p'].includes((c as HTMLElement).tagName.toLowerCase());
    if (isBlock && text && !text.endsWith('\n')) text += '\n';
    text += s;
  });
  text = text.replace(/\u00A0/g, ' ').replace(/\n{3,}/g, '\n\n');
  const plainText = text.replace(/<ref_\d+\/>/g, '').replace(/\s+/g, ' ').trim();
  return { inlineText: text.trim(), chips, plainText };
}

export function isRangeInside(root: HTMLElement, range: Range | null): boolean {
  if (!range) return false;
  try {
    return root.contains(range.commonAncestorContainer);
  } catch {
    return false;
  }
}

export function insertChipIntoEditor(root: HTMLElement, chip: ElementChipItem, preferredRange?: Range | null): Range {
  const chipEl = createChipNode(chip);
  let range: Range | null = isRangeInside(root, preferredRange || null) ? preferredRange!.cloneRange() : null;
  if (!range) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && isRangeInside(root, sel.getRangeAt(0))) {
      range = sel.getRangeAt(0).cloneRange();
    }
  }
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
  }
  range.deleteContents();
  range.insertNode(chipEl);
  const space = document.createTextNode(' ');
  const after = document.createRange();
  after.setStartAfter(chipEl);
  after.collapse(true);
  after.insertNode(space);

  const nextRange = document.createRange();
  nextRange.setStartAfter(space);
  nextRange.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(nextRange);
  return nextRange;
}

export function insertTextIntoEditor(root: HTMLElement, text: string, preferredRange?: Range | null): Range {
  let range: Range | null = isRangeInside(root, preferredRange || null) ? preferredRange!.cloneRange() : null;
  if (!range) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && isRangeInside(root, sel.getRangeAt(0))) range = sel.getRangeAt(0).cloneRange();
  }
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
  }
  range.deleteContents();
  const t = document.createTextNode(text);
  range.insertNode(t);
  const nextRange = document.createRange();
  nextRange.setStartAfter(t);
  nextRange.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(nextRange);
  return nextRange;
}

export function setEditorPlainText(root: HTMLElement, text: string): Range {
  root.textContent = text;
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  return range;
}

export function clearEditorContent(root: HTMLElement) {
  root.innerHTML = '';
}

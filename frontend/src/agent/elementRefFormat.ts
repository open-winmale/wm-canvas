import type { ElementChipItem } from './elementPicker';
import { buildElementChipsContext } from './elementPicker';

export interface ParsedRefChip {
  type: 'chip';
  id: string;
  label: string;
  kind: 'card' | 'element';
  comment?: string;
  detail: string;
}

export type UserMessageSegment = { type: 'text'; text: string } | ParsedRefChip;

function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function unescapeAttr(v: string): string {
  return v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function extractComment(detail: string): string | undefined {
  const m = detail.match(/^- 我的修改批注: ([^\n]*)$/m);
  return m && m[1].trim() ? m[1].trim() : undefined;
}

export function buildRichPrompt(userInlineText: string, chips: ElementChipItem[], meta: Omit<Parameters<typeof buildElementChipsContext>[1], 'comment' | 'index'>): string {
  if (!chips.length) return userInlineText.trim();
  const cleanText = userInlineText.replace(/\u00A0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const body = cleanText || '请针对我标注的以下目标进行处理：';
  const blocks = chips.map((chip, i) => {
    const label = chip.kind === 'card' ? (chip.info.cardName || chip.label) : chip.label;
    const kind = chip.kind === 'card' ? 'card' : 'element';
    const detail = buildElementChipsContext([chip], meta);
    return `<ref_context id="${i + 1}" label="${escapeAttr(label)}" kind="${kind}">\n${detail}\n</ref_context>`;
  });
  return `${body}\n\n${blocks.join('\n\n')}`;
}

export function parseUserMessageSegments(raw: string): UserMessageSegment[] {
  if (!raw || typeof raw !== 'string') return [];

  const byId = new Map<string, ParsedRefChip>();
  let body = raw.replace(/<ref_context\b([^>]*)>([\s\S]*?)<\/ref_context>/g, (_all, attrText: string, inner: string) => {
    const idM = attrText.match(/\bid="([^"]+)"/);
    const labelM = attrText.match(/\blabel="([^"]*)"/);
    const kindM = attrText.match(/\bkind="([^"]*)"/);
    if (idM) {
      const id = idM[1];
      byId.set(id, {
        type: 'chip',
        id,
        label: labelM ? unescapeAttr(labelM[1]) : '元素',
        kind: kindM && kindM[1] === 'card' ? 'card' : 'element',
        comment: extractComment(inner),
        detail: inner.trim(),
      });
    }
    return '\n\n';
  });

  // Legacy support: plain-text blocks previously appended at the end of the message
  const legacyChips: ParsedRefChip[] = [];
  const lines = body.split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[(?:元素标注|引用卡片)(?: #\d+)?\]\s*$/.test(lines[i])) {
      const blockLines = [lines[i]];
      let j = i + 1;
      while (j < lines.length && /^- /.test(lines[j])) {
        blockLines.push(lines[j]);
        j++;
      }
      const text = blockLines.join('\n');
      const isCard = /^\s*\[引用卡片/.test(text);
      let label = '元素';
      if (isCard) {
        const m = text.match(/^- 卡片名称: (.+)$/m);
        if (m) label = m[1].trim();
      } else {
        const tagM = text.match(/^- 元素标签: ([^\s#(]+)/m);
        const clsM = text.match(/^- 类名: ([^\s]+)/m);
        if (tagM) label = clsM && clsM[1].length <= 22 ? `${tagM[1]}.${clsM[1]}` : tagM[1];
      }
      legacyChips.push({
        type: 'chip',
        id: `legacy-${legacyChips.length + 1}`,
        label: label.slice(0, 40),
        kind: isCard ? 'card' : 'element',
        comment: extractComment(text),
        detail: text,
      });
      i = j - 1;
      continue;
    }
    kept.push(lines[i]);
  }
  body = kept.join('\n');

  const segments: UserMessageSegment[] = [];
  const emitted = new Set<string>();
  const parts = body.split(/<ref_(\d+)\/>/g);
  const pushText = (t: string) => {
    const cleaned = t.replace(/\u00A0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (!cleaned) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.type === 'text') prev.text += `\n${cleaned}`;
    else segments.push({ type: 'text', text: cleaned });
  };

  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) pushText(parts[i]);
    else {
      const chip = byId.get(parts[i]);
      if (chip && !emitted.has(parts[i])) {
        emitted.add(parts[i]);
        segments.push({ ...chip });
      }
    }
  }

  for (const [id, chip] of byId) {
    if (!emitted.has(id)) segments.push({ ...chip });
  }
  for (const chip of legacyChips) segments.push(chip);

  return segments.filter((s) => s.type === 'chip' || !!s.text.trim());
}

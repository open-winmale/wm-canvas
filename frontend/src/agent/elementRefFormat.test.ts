import { beforeEach, describe, expect, it } from 'vitest';
import { type ElementCandidateInfo, type ElementChipItem, buildElementChipsContext, collectElementInfo } from './elementPicker';
import { buildRichPrompt, parseUserMessageSegments } from './elementRefFormat';
import {
  clearEditorContent,
  createChipNode,
  getChipElementMeta,
  insertChipIntoEditor,
  serializeComposerEditor,
  updateChipNode,
} from './richComposer';

function makeInfo(tag = 'div', classes: string[] = ['mt-bottom']): ElementCandidateInfo {
  const el = document.createElement(tag);
  classes.forEach((c) => el.classList.add(c));
  document.body.appendChild(el);
  const info = collectElementInfo(el);
  info.placementId = 'plc-123';
  info.cardName = '转债市场温度';
  el.remove();
  return info;
}

function makeChip(id: string, label: string, kind: 'card' | 'element', comment = ''): ElementChipItem {
  return { id, kind, label, comment, createdAt: Date.now(), info: { ...makeInfo(), placementId: 'plc-9', cardName: '转债市场温度' } };
}

const meta = {
  pageTitle: 'WmCanvas',
  pageUrl: 'http://127.0.0.1:5188/p/1',
  capturedAt: '2026/12/24 17:00:00',
  viewportWidth: 1280,
  viewportHeight: 800,
  dpr: 1,
};

describe('行内胶囊提示词构建与历史气泡解析', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('你好 + 胶囊 + 修改一下这个 混排顺序可完整往返还原', () => {
    const editor = document.createElement('div');
    document.body.appendChild(editor);
    editor.textContent = '你好 ';
    const c1 = makeChip('c1', 'div.note', 'element', '删掉巨潮字样');
    insertChipIntoEditor(editor, c1, (() => {
      const r = document.createRange();
      r.selectNodeContents(editor);
      r.collapse(false);
      return r;
    })());
    // 接着在末尾继续输入文本（替换末尾空格范围外追加）
    editor.appendChild(document.createTextNode('修改一下这个'));

    const ser = serializeComposerEditor(editor);
    expect(ser.chips.length).toBe(1);
    expect(ser.inlineText).toContain('<ref_1/>');
    expect(ser.plainText).toBe('你好 修改一下这个');

    const wire = buildRichPrompt(ser.inlineText, ser.chips, meta);
    const segs = parseUserMessageSegments(wire);
    expect(segs.map((s) => s.type)).toEqual(['text', 'chip', 'text']);
    expect(segs[0]).toMatchObject({ type: 'text', text: '你好' });
    expect(segs[1]).toMatchObject({ type: 'chip', label: 'div.note', comment: '删掉巨潮字样' });
    expect(segs[2]).toMatchObject({ type: 'text', text: '修改一下这个' });
    const textJoined = segs.filter((s) => s.type === 'text').map((s: any) => s.text).join(' ');
    expect(textJoined).not.toContain('XPath');
    expect(wire).toContain('<ref_1/>');
  });

  it('纯卡片胶囊无文字时生成自然标题，历史解析只显示卡片名胶囊', () => {
    const chip: ElementChipItem = { ...makeChip('c2', '转债市场温度', 'card', '改成横向'), info: { ...makeInfo(), cardName: '转债市场温度', placementId: 'plc-temp' } };
    const wire = buildRichPrompt('', [chip], meta);
    expect(wire.startsWith('请针对我标注的以下目标进行处理：')).toBe(true);
    const segs = parseUserMessageSegments(wire);
    expect(segs.some((s) => s.type === 'chip' && s.label === '转债市场温度' && s.kind === 'card' && s.comment === '改成横向')).toBe(true);
  });

  it('兼容解析旧版无标签包裹的元素标注长文本块', () => {
    const info = makeInfo('div', ['note']);
    info.classes = ['note'];
    info.text = '数据源自巨潮公告（cninfo）';
    const detail = buildElementChipsContext([{ id: 'x', label: 'div.note', info, comment: '将巨潮公告这几个字给我移除一下', createdAt: 1 }], meta);
    const legacyMsg = `将巨潮公告这几个字给我移除一下\n\n${detail}`;
    const segs = parseUserMessageSegments(legacyMsg);
    const chipSeg = segs.find((s) => s.type === 'chip');
    expect(chipSeg).toBeTruthy();
    expect(chipSeg!.type === 'chip' && chipSeg!.comment).toBe('将巨潮公告这几个字给我移除一下');
    expect(chipSeg!.type === 'chip' && chipSeg!.label).toBe('div.note');
    const textOnly = segs.filter((s) => s.type === 'text').map((s: any) => s.text).join(' ');
    expect(textOnly).toContain('将巨潮公告这几个字给我移除一下');
    expect(textOnly).not.toContain('XPath');
    expect(textOnly).not.toContain('CSS Selector');
  });

  it('更新胶囊批注与删除胶囊节点后序列化结果同步更新', () => {
    const editor = document.createElement('div');
    document.body.appendChild(editor);
    const chip: ElementChipItem = makeChip('c3', 'button.px-3', 'element', '');
    insertChipIntoEditor(editor, chip);
    const node = editor.querySelector('[data-chip-id]')!;
    updateChipNode(node, { ...chip, comment: '新批注' });
    expect(getChipElementMeta(node)?.comment).toBe('新批注');
    expect(serializeComposerEditor(editor).chips[0].comment).toBe('新批注');
    node.remove();
    expect(serializeComposerEditor(editor).chips.length).toBe(0);
    clearEditorContent(editor);
    expect(editor.innerHTML).toBe('');
    expect(createChipNode(chip).getAttribute('contenteditable')).toBe('false');
  });
});

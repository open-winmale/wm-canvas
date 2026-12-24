import { describe, expect, it } from 'vitest';
import { canSubmitComposer, computeImageTargetSize, formatBytes, isImageFile, type ComposerAttachment } from './attachments';

function item(status: ComposerAttachment['status'], kind: 'image' | 'file' = 'file'): ComposerAttachment {
  return {
    localId: Math.random().toString(36).slice(2),
    status,
    fileName: kind === 'image' ? 'a.png' : 'a.csv',
    size: 100,
    ...(status === 'ready' ? { meta: { id: 'x', url: '/u', name: 'f', mimeType: 'text/plain', size: 100, kind } } : {}),
  };
}

describe('附件与图片输入纯逻辑', () => {
  it('computeImageTargetSize 按长边等比缩小且小图不放大', () => {
    expect(computeImageTargetSize(3000, 1500, 1568)).toEqual({ width: 1568, height: 784 });
    expect(computeImageTargetSize(1500, 3000, 1568)).toEqual({ width: 784, height: 1568 });
    expect(computeImageTargetSize(800, 600, 1568)).toEqual({ width: 800, height: 600 });
    expect(computeImageTargetSize(4000, 100, 1568)).toEqual({ width: 1568, height: 39 });
  });

  it('canSubmitComposer 上传中/失败禁发、非视觉模型禁带图、纯文件和纯附件无文本可发', () => {
    expect(canSubmitComposer('', [item('ready', 'file')], false)).toBe(true);
    expect(canSubmitComposer('', [], true)).toBe(false);
    expect(canSubmitComposer('hello', [item('uploading')], true)).toBe(false);
    expect(canSubmitComposer('hello', [item('error')], true)).toBe(false);
    expect(canSubmitComposer('', [item('ready', 'image')], true)).toBe(true);
    expect(canSubmitComposer('看这张图', [item('ready', 'image')], false)).toBe(false);
    // 图片和纯文件混合时，非视觉模型同样不允许发图；纯文件不受图片能力限制
    expect(canSubmitComposer('分析', [item('ready', 'file'), item('ready', 'image')], false)).toBe(false);
    expect(canSubmitComposer('分析', [item('ready', 'file')], false)).toBe(true);
  });

  it('isImageFile 与 formatBytes 辅助函数行为正确', () => {
    expect(isImageFile(new File(['x'], 'photo.jpeg', { type: 'image/jpeg' }))).toBe(true);
    expect(isImageFile(new File(['x'], 'data.csv', { type: 'text/csv' }))).toBe(false);
    expect(isImageFile(new File(['x'], 'noext', { type: 'image/png' }))).toBe(true);
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
  });
});

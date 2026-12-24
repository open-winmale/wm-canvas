import { ApiError } from '../api/client';

export interface AttachmentMeta {
  id: string;
  url: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'file';
  summaryInfo?: string;
}

export interface ComposerAttachment {
  localId: string;
  status: 'uploading' | 'ready' | 'error';
  meta?: AttachmentMeta;
  localPreviewUrl?: string;
  fileName: string;
  size: number;
  errorMsg?: string;
}

export const IMAGE_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
export const FILE_ACCEPT = '.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.log,.xml,.html,.htm,.py,.sql,.js,.ts,.yaml,.yml,.ini,.cfg,.xlsx,.pdf';

export function isImageFile(file: File): boolean {
  if (file.type in IMAGE_MIME_EXT) return true;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
}

export function computeImageTargetSize(width: number, height: number, maxEdge = 1568): { width: number; height: number } {
  if (!width || !height || width <= 0 || height <= 0) return { width: 1, height: 1 };
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width: Math.round(width), height: Math.round(height) };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function canSubmitComposer(text: string, items: ComposerAttachment[], imageCapable: boolean, extraContextCount = 0): boolean {
  for (const item of items) {
    if (item.status !== 'ready') return false;
    if (item.meta?.kind === 'image' && !imageCapable) return false;
  }
  return text.trim().length > 0 || items.length > 0 || extraContextCount > 0;
}

export function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

export async function compressImageFile(file: File, maxEdge = 1568): Promise<File> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bitmap = await createImageBitmap(file);
  }
  try {
    const { width, height } = computeImageTargetSize(bitmap.width, bitmap.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持图片压缩画布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error('图片压缩失败');
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } finally {
    bitmap.close?.();
  }
}

export async function uploadAttachment(file: File, signal?: AbortSignal): Promise<AttachmentMeta> {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/agent/attachments', { method: 'POST', body: fd, signal });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const detail = body?.detail ?? body;
    const msg = typeof detail === 'object' && detail?.message ? detail.message : (typeof detail === 'string' ? detail : `上传失败 HTTP ${res.status}`);
    throw new ApiError(msg, res.status, detail);
  }
  return body as AttachmentMeta;
}

import React, { useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Loader2, Paperclip, Sparkles, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Modal } from '../components/Modal';
import { useUi } from '../context/UiContext';
import { useToast } from '../components/Toast';
import { compressImageFile, FILE_ACCEPT, formatBytes, IMAGE_ACCEPT, isImageFile, uploadAttachment } from '../agent/attachments';
import type { AttachmentMeta } from '../agent/attachments';

type PromptMode = 'wmshare' | 'custom' | 'skill' | 'mcp';

export function buildAiPastePrompt(mode: PromptMode, rawText: string, hasFiles = false): string {
  let text = (rawText || '').trim();
  if (!text && hasFiles) {
    if (mode === 'wmshare') text = '请识别我上传的凭证截图或附件文件中的 Client ID 与 API Key（client_secret），整理后生成配置确认卡片。';
    else if (mode === 'skill') text = '请阅读我上传的 Skill 文件、压缩包说明文档或截图图片内容，整理成规范的 SKILL.md 并生成导入确认卡片。';
    else if (mode === 'mcp') text = '请阅读我上传的 MCP 配置文件、文档或截图内容，提取配置参数后调用 propose_mcp_server 生成配置确认卡片。';
    else text = '请阅读我上传的接口文档文件或截图内容，梳理参数并生成数据源配置确认卡片。';
  }

  if (mode === 'mcp') {
    return [
      '请帮我配置一个 MCP 服务到平台。请使用 propose_mcp_server 工具提交提案（支持直接传 mcpServers 字典或 command/args/url 等字段；敏感 token/API Key 放 secretEnv 或 secretHeaders，若还缺密钥请在 requiredSecrets 中列出），它会自动试连测试并弹出确认卡片，我会核对后点击「允许添加」。',
      '下面是我提供的 MCP 配置 JSON / 说明文字（若还有图片或附件，请结合查看识别其中的配置参数；图片中的文字若与文本冲突请优先询问或核对），请正确解析：',
      '',
      '【提供内容开始】',
      text,
      '【提供内容结束】',
    ].join('\n');
  }
  if (mode === 'skill') {
    return [
      '请帮我导入或创建一个 Skill 到平台。请先阅读我提供的 SKILL.md 文本、上传的文件/截图材料或技能说明/链接（若提供链接请先用 fetch_web_page 联网读懂内容；文件附件可用 read_attachment 分页读取），整理成符合规范（frontmatter 含小写连字符 name 与清晰 description）的完整 SKILL.md，然后调用 propose_skill 工具生成确认卡片，我会点击「允许添加」确认导入。',
      '下面是我提供的材料：',
      '',
      '【提供材料开始】',
      text,
      '【提供材料结束】',
    ].join('\n');
  }
  if (mode === 'wmshare') {
    return [
      '请帮我配置或更新 Wmshare 行情数据源的连接凭证。请使用 datasource-onboarding 技能生成 target 为 wmshare_builtin 的数据源确认卡片，我会核对后点击「允许添加」让凭证生效。',
      '下面是我提供的凭证文字（若附带了凭证截图或文件，请仔细识别图中的 Client ID 与 API Key），请从中提取 Client ID 与 API Key（client_secret），不要编造缺失的值：',
      '',
      '【粘贴内容开始】',
      text,
      '【粘贴内容结束】',
    ].join('\n');
  }
  return [
    '请帮我接入以下数据接口或数据源到当前看板。请使用 datasource-onboarding 技能：先用 fetch_web_page 读取接口文档（若有 URL）或用 probe_http_sample 真实试取接口（若上传了接口文档附件或截图，请结合附件内容提取接口地址与参数），再通过 propose_datasource 生成确认卡片，我点击「允许添加」确认后再帮我建卡。',
    '我提供的接口信息、cURL 或参数说明如下：',
    '',
    '【提供内容开始】',
    text,
    '【提供内容结束】',
  ].join('\n');
}

interface PendingFileItem {
  localId: string;
  fileName: string;
  size: number;
  isImg: boolean;
  previewUrl?: string;
  status: 'uploading' | 'ready' | 'error';
  meta?: AttachmentMeta;
  errorMsg?: string;
}

const ACCEPT_ALL = `${IMAGE_ACCEPT},${FILE_ACCEPT},.zip`;

export function AiConfigFromTextButton({ mode, className = '', buttonText }: { mode: PromptMode; className?: string; buttonText?: string }) {
  const { closeSettings } = useUi();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [items, setItems] = useState<PendingFileItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<PendingFileItem[]>([]);
  itemsRef.current = items;

  const addFiles = (files: FileList | File[]) => {
    const arr = Array.from(files || []);
    if (!arr.length) return;
    for (const file of arr) {
      if (file.size > 20 * 1024 * 1024) {
        toast(`文件「${file.name}」超过 20MB 上限，已跳过`, { type: 'error' });
        continue;
      }
      const localId = `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const isImg = isImageFile(file);
      const previewUrl = isImg ? URL.createObjectURL(file) : undefined;
      const placeholder: PendingFileItem = { localId, fileName: file.name || '粘贴图片.png', size: file.size, isImg, previewUrl, status: 'uploading' };
      setItems((prev) => [...prev.slice(-7), placeholder]);

      void (async () => {
        try {
          const toUpload = isImg ? await compressImageFile(file, 1568) : file;
          const meta = await uploadAttachment(toUpload);
          setItems((prev) => prev.map((it) => (it.localId === localId ? { ...it, status: 'ready', meta, size: meta.size } : it)));
        } catch (err: any) {
          setItems((prev) => prev.map((it) => (it.localId === localId ? { ...it, status: 'error', errorMsg: err?.message || '上传失败' } : it)));
        }
      })();
    }
  };

  const removeItem = (localId: string) => {
    const target = itemsRef.current.find((x) => x.localId === localId);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    setItems((prev) => prev.filter((x) => x.localId !== localId));
  };

  const resetAndClose = () => {
    setOpen(false);
    setText('');
    itemsRef.current.forEach((x) => { if (x.previewUrl) URL.revokeObjectURL(x.previewUrl); });
    setItems([]);
    setDragOver(false);
  };

  const readyItems = items.filter((x) => x.status === 'ready' && x.meta);
  const uploadingCount = items.filter((x) => x.status === 'uploading').length;
  const canSendAny = Boolean(text.trim()) || readyItems.length > 0;

  const dispatchToAgent = (kind: 'auto' | 'draft') => {
    if (kind === 'draft' && readyItems.length === 0 && items.length === 0) {
      const prompt = text.trim();
      setOpen(false);
      setText('');
      closeSettings();
      if (window.location.pathname.startsWith('/p/')) {
        window.dispatchEvent(new Event('wm:agent-open-panel'));
        window.dispatchEvent(new CustomEvent('wm:agent-draft', { detail: { text: prompt } }));
      } else {
        window.sessionStorage.setItem('wm_pending_agent_prompt', JSON.stringify({ text: prompt, kind: 'draft', nonce: Date.now() }));
        navigate('/');
      }
      return;
    }

    if (uploadingCount > 0) {
      toast('还有附件正在上传中，请稍候几秒再发送');
      return;
    }
    const attachmentIds = readyItems.map((x) => x.meta!.id);
    const prompt = buildAiPastePrompt(mode, text, attachmentIds.length > 0);
    setOpen(false);
    setText('');
    setItems([]);
    setDragOver(false);
    closeSettings();

    if (kind === 'draft' && attachmentIds.length === 0) {
      if (window.location.pathname.startsWith('/p/')) {
        window.dispatchEvent(new Event('wm:agent-open-panel'));
        window.dispatchEvent(new CustomEvent('wm:agent-draft', { detail: { text: prompt } }));
      } else {
        window.sessionStorage.setItem('wm_pending_agent_prompt', JSON.stringify({ text: prompt, kind: 'draft', nonce: Date.now() }));
        navigate('/');
      }
      return;
    }

    // 携带附件或点击「直接发给 AI」时：通过 auto-prompt 连同 attachmentIds 直接发送
    if (window.location.pathname.startsWith('/p/')) {
      window.dispatchEvent(new CustomEvent('wm:agent-auto-prompt', { detail: { text: prompt, attachmentIds } }));
    } else {
      window.sessionStorage.setItem('wm_pending_agent_prompt', JSON.stringify({ text: prompt, kind: 'auto', attachmentIds, nonce: Date.now() }));
      navigate('/');
    }
  };

  const title = mode === 'wmshare' ? '让 AI 帮我配置 wmshare 凭证' : mode === 'skill' ? '让 AI 帮我导入 Skill' : mode === 'mcp' ? '让 AI 帮我配置 MCP' : '让 AI 帮我接入数据源';

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid={`ai-config-from-text-${mode}`}
        className={className || 'px-4 py-2 rounded-xl border border-indigo-200 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100 text-xs font-medium cursor-pointer flex items-center gap-1.5 transition-colors'}
      >
        <Sparkles size={14} /> {buttonText || (mode === 'skill' ? '让 AI 帮我导入' : '让 AI 帮我配置')}
      </button>

      <Modal open={open} onClose={resetAndClose} title={title} width="max-w-xl">
        <div
          className={`p-5 space-y-3 transition-colors ${dragOver ? 'bg-indigo-50/60' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); }}
        >
          <p className="text-xs text-neutral-600 leading-relaxed">
            {mode === 'wmshare' && '直接粘贴你的凭证文字即可，或上传/粘贴凭证截图（截图里的 Client ID 和 API Key 也能被识别）。AI 会自动提取并弹出「确认卡片」，你点「允许添加」后才会生效。'}
            {mode === 'custom' && '直接粘贴接口文档链接、cURL 命令或参数说明，也可以上传接口文档截图/PDF 等文件。AI 会联网读文档并试取真实数据，然后弹出确认卡片等你批准。'}
            {mode === 'skill' && '粘贴 SKILL.md 文本、上传技能 Markdown/说明文件或截图都可以（本地 .zip 包也可在此添加或直接用页面上的导入按钮）。AI 整理校验后会弹出确认卡片等你批准导入。'}
            {mode === 'mcp' && '直接粘贴 mcpServers JSON 配置片段、上传配置文件 JSON 或文档链接都可以。AI 解析并自动试连测试后会弹出确认卡片，你点「允许添加」后生效。'}
          </p>

          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const files: File[] = [];
              const it = e.clipboardData?.items;
              if (it) {
                for (let i = 0; i < it.length; i++) {
                  if (it[i].kind === 'file') {
                    const f = it[i].getAsFile();
                    if (f) files.push(f);
                  }
                }
              }
              if (files.length > 0) {
                e.preventDefault();
                addFiles(files);
              }
            }}
            rows={6}
            placeholder={mode === 'wmshare' ? 'WMSHARE_CLIENT_ID=wm_open_...\nWMSHARE_CLIENT_SECRET=...\n\n也可直接 Ctrl+V 粘贴凭证截图…' : mode === 'skill' ? '---\nname: my-research-sop\ndescription: ...\n---\n\n粘贴 SKILL.md 内容，或上传/粘贴技能文档与截图…' : mode === 'mcp' ? '{\n  "mcpServers": {\n    "my-server": { "command": "npx", "args": ["-y", "..."] }\n  }\n}\n\n也可直接粘贴配置截图…' : 'https://api.example.com/docs/weather\n\n也可上传接口文档截图、PDF 或粘贴 curl 说明…'}
            data-testid="ai-config-paste-textarea"
            className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs font-mono leading-relaxed outline-none focus:border-neutral-500"
          />

          <input ref={fileInputRef} type="file" multiple accept={ACCEPT_ALL} className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-neutral-50 text-xs text-neutral-700 cursor-pointer flex items-center gap-1.5"
              data-testid="ai-config-add-file-btn"
            >
              <Paperclip size={13} /> 添加图片 / 文件附件
            </button>
            <span className="text-[11px] text-neutral-400">支持选择文件、拖入弹窗或 Ctrl+V 粘贴截图</span>
          </div>

          {items.length > 0 && (
            <div className="space-y-1.5" data-testid="ai-config-file-list">
              {items.map((it) => (
                <div key={it.localId} className="flex items-center gap-2.5 rounded-lg border border-neutral-200 bg-neutral-50/70 px-2.5 py-1.5 text-xs">
                  {it.isImg && it.previewUrl ? (
                    <img src={it.previewUrl} alt={it.fileName} className="w-9 h-9 rounded object-cover border border-neutral-200 shrink-0 bg-white" />
                  ) : (
                    <FileText size={18} className="text-neutral-400 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-medium text-neutral-800 truncate">{it.fileName}</div>
                    <div className={`text-[10px] ${it.status === 'error' ? 'text-red-600' : 'text-neutral-500'}`}>
                      {it.status === 'uploading' ? '上传中…' : it.status === 'error' ? (it.errorMsg || '上传失败') : `${formatBytes(it.size)} · 已就绪`}
                    </div>
                  </div>
                  {it.status === 'uploading' && <Loader2 size={13} className="animate-spin text-neutral-400" />}
                  <button type="button" onClick={() => removeItem(it.localId)} className="p-1 text-neutral-400 hover:text-red-600 cursor-pointer" title="移除附件"><X size={14} /></button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-100 flex-wrap">
            <button type="button" onClick={resetAndClose} className="px-3 py-2 rounded-xl text-xs text-neutral-600 hover:bg-neutral-100 cursor-pointer">取消</button>
            <div className="flex items-center gap-2">
              {items.length === 0 && (
                <button
                  type="button"
                  disabled={!text.trim()}
                  onClick={() => dispatchToAgent('draft')}
                  className="px-3 py-2 rounded-xl border border-neutral-200 bg-white text-xs font-medium cursor-pointer disabled:opacity-40 hover:bg-neutral-50"
                >
                  放入输入框（稍后手动发）
                </button>
              )}
              <button
                type="button"
                disabled={!canSendAny || uploadingCount > 0}
                onClick={() => dispatchToAgent('auto')}
                data-testid="ai-config-send-btn"
                className="px-4 py-2 rounded-xl bg-neutral-900 text-white text-xs font-medium cursor-pointer disabled:opacity-40 hover:bg-neutral-800 flex items-center gap-1.5"
              >
                {uploadingCount > 0 ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                {uploadingCount > 0 ? '附件上传中…' : '直接发给 AI 配置'}
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}

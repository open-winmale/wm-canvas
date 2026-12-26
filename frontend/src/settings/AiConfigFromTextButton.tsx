import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Modal } from '../components/Modal';
import { useUi } from '../context/UiContext';

export function buildAiPastePrompt(mode: 'wmshare' | 'custom', rawText: string): string {
  const text = rawText.trim();
  if (mode === 'wmshare') {
    return [
      '请帮我配置或更新 Wmshare 行情数据源的连接凭证。请使用 datasource-onboarding 技能生成 target 为 wmshare_builtin 的数据源确认卡片，我会核对后点击「允许添加」让凭证生效。',
      '下面是我粘贴的凭证相关文字，请从中提取 Client ID 与 API Key（client_secret），不要编造缺失的值：',
      '',
      '【粘贴内容开始】',
      text,
      '【粘贴内容结束】',
    ].join('\n');
  }
  return [
    '请帮我接入以下数据接口或数据源到当前看板。请使用 datasource-onboarding 技能：先用 fetch_web_page 读取接口文档（若有 URL）或用 probe_http_sample 真实试取接口，再通过 propose_datasource 生成确认卡片，我点击「允许添加」确认后再帮我建卡。',
    '我提供的接口信息、cURL 或参数说明如下：',
    '',
    '【提供内容开始】',
    text,
    '【提供内容结束】',
  ].join('\n');
}

export function AiConfigFromTextButton({ mode, className = '' }: { mode: 'wmshare' | 'custom'; className?: string }) {
  const { closeSettings } = useUi();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');

  const dispatchToAgent = (kind: 'auto' | 'draft') => {
    const prompt = buildAiPastePrompt(mode, text);
    const payload = JSON.stringify({ text: prompt, kind, nonce: Date.now() });
    setOpen(false);
    setText('');
    closeSettings();

    if (window.location.pathname.startsWith('/p/')) {
      window.dispatchEvent(new Event('wm:agent-open-panel'));
      window.dispatchEvent(new CustomEvent(kind === 'auto' ? 'wm:agent-auto-prompt' : 'wm:agent-draft', { detail: { text: prompt } }));
    } else {
      window.sessionStorage.setItem('wm_pending_agent_prompt', payload);
      navigate('/');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid={`ai-config-from-text-${mode}`}
        className={className || 'px-4 py-2 rounded-xl border border-indigo-200 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100 text-xs font-medium cursor-pointer flex items-center gap-1.5 transition-colors'}
      >
        <Sparkles size={14} /> 让 AI 帮我配置
      </button>

      <Modal open={open} onClose={() => setOpen(false)} title={mode === 'wmshare' ? '让 AI 帮我配置 wmshare 凭证' : '让 AI 帮我接入数据源'} width="max-w-xl">
        <div className="p-5 space-y-3">
          <p className="text-xs text-neutral-600 leading-relaxed">
            {mode === 'wmshare'
              ? '直接粘贴你的凭证文字即可（例如 .env 配置片段、包含 Client ID 和 API Key 的一段话）。AI 会自动提取并弹出「确认卡片」，你点「允许添加」后才会生效。'
              : '直接粘贴接口文档链接、cURL 命令、OpenAPI 片段或参数说明文字即可。AI 会联网读文档并试取真实数据，然后弹出确认卡片等你批准。'}
          </p>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={7}
            placeholder={mode === 'wmshare' ? 'WMSHARE_CLIENT_ID=wm_open_...\nWMSHARE_CLIENT_SECRET=...' : 'https://api.example.com/docs/weather\n\n或者粘贴 curl 命令、参数说明等任意文字…'}
            data-testid="ai-config-paste-textarea"
            className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs font-mono leading-relaxed outline-none focus:border-neutral-500"
          />
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-100 flex-wrap">
            <button type="button" onClick={() => setOpen(false)} className="px-3 py-2 rounded-xl text-xs text-neutral-600 hover:bg-neutral-100 cursor-pointer">取消</button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!text.trim()}
                onClick={() => dispatchToAgent('draft')}
                className="px-3 py-2 rounded-xl border border-neutral-200 bg-white text-xs font-medium cursor-pointer disabled:opacity-40 hover:bg-neutral-50"
              >
                放入输入框（稍后手动发）
              </button>
              <button
                type="button"
                disabled={!text.trim()}
                onClick={() => dispatchToAgent('auto')}
                data-testid="ai-config-send-btn"
                className="px-4 py-2 rounded-xl bg-neutral-900 text-white text-xs font-medium cursor-pointer disabled:opacity-40 hover:bg-neutral-800 flex items-center gap-1.5"
              >
                <Sparkles size={13} /> 直接发给 AI 配置
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}

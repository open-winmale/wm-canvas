import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, Eye, EyeOff, KeyRound, PlugZap, Save, XCircle } from 'lucide-react';
import { apiGet, apiPost, apiPut } from '../api/client';
import { Modal } from '../components/Modal';
import { useToast } from '../components/Toast';
import { useUi } from '../context/UiContext';
import { DataSourcesSection } from '../datasources/DataSourcesSection';
import { AgentSettingsSection } from './AgentSettingsSection';
import type { SettingsTab } from '../context/UiContext';

interface WmPublicSettings {
  baseUrl: string;
  clientId: string;
  clientIdPreview: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  defaultMarket: string;
  authMode: string;
  sdkVersion: string;
  envPath: string;
}

export function SettingsModal() {
  const { settingsOpen, closeSettings, settingsInitialTab } = useUi();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [tab, setTab] = useState<SettingsTab>('wmshare');
  const { data, isLoading } = useQuery({
    queryKey: ['wmshareSettings'],
    queryFn: () => apiGet<WmPublicSettings>('/api/settings/wmshare'),
    enabled: settingsOpen,
  });

  const [baseUrl, setBaseUrl] = useState('https://api.winmale.com');
  const [clientId, setClientId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [market, setMarket] = useState('cn');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settingsOpen) setTab(settingsInitialTab || 'wmshare');
  }, [settingsOpen, settingsInitialTab]);

  useEffect(() => {
    if (data && settingsOpen) {
      setBaseUrl(data.baseUrl || 'https://api.winmale.com');
      setClientId(data.clientId || '');
      setApiKey('');
      setMarket(data.defaultMarket || 'cn');
      setTestResult(null);
    }
  }, [data, settingsOpen]);

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiPost('/api/settings/wmshare/test', {
        baseUrl,
        clientId,
        apiKey: apiKey || null,
        defaultMarket: market,
      });
      setTestResult(res);
    } catch (err: any) {
      setTestResult({ ok: false, message: err.message || '测试请求失败', hint: err.hint });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await apiPut('/api/settings/wmshare', {
        baseUrl,
        clientId,
        apiKey: apiKey || null,
        defaultMarket: market,
      });
      await queryClient.invalidateQueries({ queryKey: ['wmshareSettings'] });
      await queryClient.invalidateQueries({ queryKey: ['wm-port-query'] });
      setApiKey('');
      toast('已原子写入本地 .env 并立即生效（前端与沙箱不会拿到明文密钥）', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '保存失败', { type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={settingsOpen} onClose={closeSettings} title="设置" width={tab === 'agent' ? 'max-w-3xl' : 'max-w-2xl'}>
      <div className="px-6 pt-3 flex flex-wrap gap-5 border-b border-neutral-100 text-xs font-medium">
        <button
          type="button"
          onClick={() => setTab('agent')}
          data-testid="settings-tab-agent"
          className={`pb-3 border-b-2 cursor-pointer ${tab === 'agent' ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-800'}`}
        >
          AI 智能体 (Pi)
        </button>
        <button
          type="button"
          onClick={() => setTab('wmshare')}
          data-testid="settings-tab-wmshare"
          className={`pb-3 border-b-2 cursor-pointer ${tab === 'wmshare' ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-800'}`}
        >
          Wmshare 数据源 (Python SDK)
        </button>
        <button
          type="button"
          onClick={() => setTab('datasources')}
          data-testid="settings-tab-datasources"
          className={`pb-3 border-b-2 cursor-pointer ${tab === 'datasources' ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-800'}`}
        >
          HTTP / 静态数据源
        </button>
      </div>

      {tab === 'agent' ? (
        <AgentSettingsSection active={settingsOpen && tab === 'agent'} />
      ) : tab === 'wmshare' ? (
        <div className="p-6 space-y-5">
          {isLoading || !data ? (
            <div className="text-xs text-neutral-500 py-8 text-center">加载配置中…</div>
          ) : (
            <>
              <div className={`rounded-xl p-3.5 text-xs border space-y-1.5 ${data.authMode === 'credentials' ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800' : 'bg-amber-50/70 border-amber-200 text-amber-800'}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {data.authMode === 'credentials' ? <CheckCircle2 size={15} /> : <PlugZap size={15} />}
                    <span>
                      {data.authMode === 'credentials' ? '已配置应用凭证（专属额度）' : data.authMode === 'partial' ? '凭证未完整（需成对填写）' : '未配置凭证（匿名公共池）'}
                      {' · '}SDK v{data.sdkVersion}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] opacity-80">存储：项目 .env</span>
                </div>
                {data.authMode !== 'credentials' && (
                  <p className="text-[11px] text-amber-800/90 leading-relaxed">
                    匿名公共池免费额度由全体用户共享，用完后数据卡片会报错且重试无效；建议提前点击下方「获取 wmshare API KEY」免费申请专属凭证并填入保存。
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-neutral-700 mb-1.5">API Base URL</label>
                  <input
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1.5">Client ID</label>
                  <input
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder="wm_open_..."
                    data-testid="settings-client-id"
                    className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1.5">默认市场 (market)</label>
                  <select
                    value={market}
                    onChange={(e) => setMarket(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs bg-white outline-none cursor-pointer"
                  >
                    <option value="cn">cn（A股 / 默认自动归一标的）</option>
                    <option value="hk">hk（港股专项）</option>
                    <option value="us">us（美股专项）</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-neutral-700">API Key（对应 client_secret）</label>
                    <a
                      href="https://open.winmale.com/sdk-api"
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="get-wmshare-api-key-btn"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 hover:text-neutral-900 border border-neutral-200/80 transition-colors"
                    >
                      <KeyRound size={12} /> 获取 wmshare API KEY <ExternalLink size={11} className="opacity-60" />
                    </a>
                  </div>
                  <div className="relative">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={data.apiKeyPreview ? `已配置 ${data.apiKeyPreview} · 留空保持不变` : '输入 API Key；留空则使用匿名公共池'}
                      data-testid="settings-api-key"
                      className="w-full pl-3 pr-10 py-2 rounded-xl border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
                    />
                    <button type="button" onClick={() => setShowKey((v) => !v)} className="absolute right-2.5 top-2 text-neutral-400 hover:text-neutral-700 cursor-pointer" title={showKey ? '隐藏输入' : '显示本次输入'}>
                      {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  <p className="text-[11px] text-neutral-500 mt-1.5">
                    密钥仅保存在后端本地 <code className="font-mono">.env</code> 文件中，浏览器只拿到掩码；若同时留空 Client ID 与 API Key 则切回匿名公共池。
                  </p>
                </div>
              </div>

              {testResult && (
                <div className={`rounded-xl p-4 text-xs border space-y-1.5 ${testResult.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`} data-testid="wmshare-test-result">
                  <div className="font-semibold">{testResult.ok ? '连接测试通过' : '连接测试未通过'}：{testResult.message}</div>
                  {testResult.ok && (
                    <div className="text-[11px] opacity-90 flex flex-wrap gap-x-4 gap-y-1 font-mono">
                      <span>延迟 {testResult.latencyMs} ms</span>
                      <span>模式 {testResult.authMode}</span>
                      {testResult.catalogFunctions ? <span>目录函数 {testResult.catalogFunctions}</span> : null}
                      {testResult.sample?.close ? <span>样本收盘 {testResult.sample.close}</span> : null}
                    </div>
                  )}
                  {testResult.hint && <div className="text-[11px] opacity-90">建议：{testResult.hint}</div>}
                  {!testResult.ok && (
                    <div className="pt-1.5">
                      <a
                        href="https://open.winmale.com/sdk-api"
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="wmshare-test-apply-link"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white text-neutral-800 border border-red-200 hover:bg-red-50 transition-colors"
                      >
                        <KeyRound size={11} /> 前往申请 wmshare API KEY <ExternalLink size={10} />
                      </a>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-neutral-100">
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleTest}
                  data-testid="settings-test-btn"
                  className="px-4 py-2 rounded-xl border border-neutral-200 bg-white text-xs font-medium hover:bg-neutral-50 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                >
                  <PlugZap size={14} /> {testing ? '测试中（真实取数验证）…' : '测试连接'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  data-testid="settings-save-btn"
                  className="px-4 py-2 rounded-xl bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                >
                  <Save size={14} /> {saving ? '保存中…' : '保存到 .env'}
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <DataSourcesSection />
      )}
    </Modal>
  );
}

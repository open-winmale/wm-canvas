import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Loader2, Plus, PlugZap, Server, Trash2, X } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../api/client';
import { ConfirmDialog } from '../components/Modal';
import { useToast } from '../components/Toast';
import { buildSecretPayload, type CustomSecretRow } from './authSecretForm';
import { AiConfigFromTextButton } from '../settings/AiConfigFromTextButton';

interface DataSourceItem {
  id: string;
  type: 'http' | 'static';
  name: string;
  baseUrl: string;
  authType: string;
  enabled: boolean;
  origin: string;
  security: Record<string, any>;
  config: Record<string, any>;
  hasSecret: boolean;
  secretKeys: string[];
  operationCount: number;
}

interface ParamSpec {
  name: string;
  label?: string;
  type: string;
  in: string;
  required: boolean;
  default?: any;
  description?: string;
}

interface OperationItem {
  id: string;
  operation: string;
  label: string;
  description: string;
  method: string;
  path: string;
  requestTemplate: Record<string, any>;
  paramsSchema: ParamSpec[];
  responseMapping: Record<string, any>;
  defaultCacheTtlSec: number;
  enabled: boolean;
}

interface OpForm {
  id: string;
  operation: string;
  label: string;
  description: string;
  method: string;
  path: string;
  paramsSchema: ParamSpec[];
  requestTemplateText: string;
  recordsPath: string;
  valuePath: string;
  columnsText: string;
  defaultCacheTtlSec: string;
  testArgsText: string;
}

const EMPTY_OP_FORM: OpForm = {
  id: '',
  operation: '',
  label: '',
  description: '',
  method: 'GET',
  path: '',
  paramsSchema: [],
  requestTemplateText: '{\n  "query": {}\n}',
  recordsPath: '',
  valuePath: '',
  columnsText: '[\n  {\n    "key": "city",\n    "label": "城市"\n  }\n]',
  defaultCacheTtlSec: '60',
  testArgsText: '{}',
};

const AUTH_OPTIONS = [
  { value: 'none', label: '无鉴权（公开接口）' },
  { value: 'bearer', label: 'Bearer Token（写入 Authorization 头）' },
  { value: 'api_key_header', label: 'API Key 自定义请求头' },
  { value: 'api_key_query', label: 'API Key 作为 URL 查询参数' },
  { value: 'basic', label: 'Basic Auth（账号密码）' },
  { value: 'template', label: '自定义模板占位（{{secret.xxx}}）' },
];

export function DataSourcesSection() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: list = [], isLoading } = useQuery({
    queryKey: ['datasources'],
    queryFn: () => apiGet<DataSourceItem[]>('/api/datasources'),
  });

  const [srcFormOpen, setSrcFormOpen] = useState(false);
  const [editingSrc, setEditingSrc] = useState<DataSourceItem | null>(null);
  const [srcType, setSrcType] = useState<'http' | 'static'>('http');
  const [srcName, setSrcName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [authType, setAuthType] = useState('none');
  const [authKeyName, setAuthKeyName] = useState('X-API-KEY');
  const [tokenValue, setTokenValue] = useState('');
  const [basicUsername, setBasicUsername] = useState('');
  const [basicPassword, setBasicPassword] = useState('');
  const [customSecretRows, setCustomSecretRows] = useState<CustomSecretRow[]>([{ key: 'apiKey', value: '' }]);
  const [clearSecret, setClearSecret] = useState(false);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [allowHttp, setAllowHttp] = useState(false);
  const [staticText, setStaticText] = useState('[]');
  const [busy, setBusy] = useState(false);
  const [srcTestRes, setSrcTestRes] = useState<any>(null);
  const [srcTestLoading, setSrcTestLoading] = useState(false);

  const [expandedSrcId, setExpandedSrcId] = useState('');
  const [opsMap, setOpsMap] = useState<Record<string, OperationItem[]>>({});
  const [opFormSrcId, setOpFormSrcId] = useState('');
  const [opForm, setOpForm] = useState<OpForm>(EMPTY_OP_FORM);
  const [opTestRes, setOpTestRes] = useState<Record<string, any>>({});
  const [opTesting, setOpTesting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'src' | 'op'; srcId: string; id: string; name: string } | null>(null);
  const [inUseConfirm, setInUseConfirm] = useState<{ message: string; usedByCards: string[]; retry: () => void } | null>(null);

  const invalidate = async () => {
    await qc.invalidateQueries({ queryKey: ['datasources'] });
    if (expandedSrcId) await loadOps(expandedSrcId);
  };

  const loadOps = async (srcId: string) => {
    try {
      const rows = await apiGet<OperationItem[]>(`/api/datasources/${srcId}/operations`);
      setOpsMap((prev) => ({ ...prev, [srcId]: rows }));
    } catch (err: any) {
      toast(err.message || '加载接口列表失败', { type: 'error' });
    }
  };

  const openCreateSrc = () => {
    setEditingSrc(null);
    setSrcType('http');
    setSrcName('');
    setBaseUrl('');
    setAuthType('none');
    setAuthKeyName('X-API-KEY');
    setTokenValue('');
    setBasicUsername('');
    setBasicPassword('');
    setCustomSecretRows([{ key: 'apiKey', value: '' }]);
    setClearSecret(false);
    setAllowPrivate(false);
    setAllowHttp(false);
    setStaticText('[]');
    setSrcTestRes(null);
    setSrcFormOpen(true);
  };

  const openEditSrc = (s: DataSourceItem) => {
    setEditingSrc(s);
    setSrcType(s.type);
    setSrcName(s.name);
    setBaseUrl(s.baseUrl || '');
    setAuthType(s.authType || 'none');
    setAuthKeyName(s.config?.authKeyName || s.config?.authQueryName || (s.authType === 'api_key_query' ? 'api_key' : 'X-API-KEY'));
    setTokenValue('');
    setBasicUsername('');
    setBasicPassword('');
    setCustomSecretRows(s.secretKeys.length ? s.secretKeys.map((k) => ({ key: k, value: '' })) : [{ key: 'apiKey', value: '' }]);
    setClearSecret(false);
    setAllowPrivate(Boolean(s.security?.allowPrivateNetwork));
    setAllowHttp(Boolean(s.security?.allowInsecureHttp));
    setStaticText(typeof s.config?.data === 'string' ? s.config.data : JSON.stringify(s.config?.data ?? [], null, 2));
    setSrcTestRes(null);
    setSrcFormOpen(true);
  };

  const buildSrcPayload = () => {
    let staticVal: any = undefined;
    if (srcType === 'static') {
      staticVal = JSON.parse(staticText || '[]');
    }
    const config: Record<string, any> = srcType === 'http' ? { timeout: 20 } : { data: staticVal };
    if (authType === 'api_key_header') config.authKeyName = authKeyName.trim() || 'X-API-KEY';
    if (authType === 'api_key_query') config.authQueryName = authKeyName.trim() || 'api_key';
    return {
      type: srcType,
      name: srcName.trim() || (srcType === 'http' ? '自定义接口源' : '静态数据源'),
      baseUrl: srcType === 'http' ? baseUrl.trim() : '',
      authType: srcType === 'http' ? authType : 'none',
      config,
      secret: clearSecret ? {} : buildSecretPayload(authType, {
        tokenValue,
        username: basicUsername,
        password: basicPassword,
        customRows: customSecretRows,
      }),
      clearSecret,
      security: { allowPrivateNetwork: allowPrivate, allowInsecureHttp: allowHttp },
    };
  };

  const saveSrc = async () => {
    setBusy(true);
    try {
      const payload = buildSrcPayload();
      if (editingSrc) {
        const patch: Record<string, any> = { ...payload };
        delete patch.type;
        if (!payload.clearSecret && !Object.keys(payload.secret).length) delete patch.secret;
        await apiPatch(`/api/datasources/${editingSrc.id}`, patch);
      } else {
        await apiPost('/api/datasources', payload);
      }
      await qc.invalidateQueries({ queryKey: ['datasources'] });
      setSrcFormOpen(false);
      toast('数据源连接已保存，密钥已加密存储');
    } catch (err: any) {
      toast(err.message || '保存数据源失败', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const testSrc = async () => {
    setSrcTestLoading(true);
    setSrcTestRes(null);
    try {
      const p = buildSrcPayload();
      const res = await apiPost('/api/datasources/test', {
        type: p.type, config: p.config, baseUrl: p.baseUrl, authType: p.authType,
        secret: p.clearSecret ? {} : p.secret, clearSecret: p.clearSecret, security: p.security,
        sourceId: editingSrc?.id,
      });
      setSrcTestRes(res);
    } catch (err: any) {
      setSrcTestRes({ ok: false, message: err.message || '测试失败' });
    } finally {
      setSrcTestLoading(false);
    }
  };

  const toggleExpand = async (srcId: string) => {
    if (expandedSrcId === srcId) {
      setExpandedSrcId('');
      setOpFormSrcId('');
      return;
    }
    setExpandedSrcId(srcId);
    setOpFormSrcId('');
    await loadOps(srcId);
  };

  const openOpForm = (srcId: string, op?: OperationItem) => {
    setOpFormSrcId(srcId);
    setExpandedSrcId(srcId);
    if (!opsMap[srcId]) loadOps(srcId);
    if (!op) {
      setOpForm({ ...EMPTY_OP_FORM });
      return;
    }
    setOpForm({
      id: op.id,
      operation: op.operation,
      label: op.label,
      description: op.description || '',
      method: op.method,
      path: op.path,
      paramsSchema: (op.paramsSchema || []).map((p) => ({ ...p })),
      requestTemplateText: JSON.stringify(op.requestTemplate || {}, null, 2),
      recordsPath: op.responseMapping?.recordsPath || '',
      valuePath: op.responseMapping?.valuePath || '',
      columnsText: op.responseMapping?.columns ? JSON.stringify(op.responseMapping.columns, null, 2) : '',
      defaultCacheTtlSec: String(op.defaultCacheTtlSec || 60),
      testArgsText: JSON.stringify(Object.fromEntries((op.paramsSchema || []).filter((p) => p.default !== undefined).map((p) => [p.name, p.default])), null, 2),
    });
  };

  const buildOpPayload = () => {
    let reqTmpl: any = {};
    let cols: any = undefined;
    let testArgs: any = {};
    try {
      reqTmpl = opForm.requestTemplateText.trim() ? JSON.parse(opForm.requestTemplateText) : {};
      if (opForm.columnsText.trim()) cols = JSON.parse(opForm.columnsText);
      testArgs = opForm.testArgsText.trim() ? JSON.parse(opForm.testArgsText) : {};
    } catch {
      throw new Error('请求模板、列映射或测试参数不是有效的 JSON');
    }
    const responseMapping: Record<string, any> = {};
    if (opForm.recordsPath.trim()) responseMapping.recordsPath = opForm.recordsPath.trim();
    if (opForm.valuePath.trim()) responseMapping.valuePath = opForm.valuePath.trim();
    if (Array.isArray(cols) && cols.length) responseMapping.columns = cols;
    return {
      operationKey: opForm.operation.trim(),
      label: opForm.label.trim() || opForm.operation.trim(),
      description: opForm.description.trim(),
      method: opForm.method,
      path: opForm.path.trim(),
      requestTemplate: reqTmpl,
      paramsSchema: opForm.paramsSchema.map((p) => {
        const out: Record<string, any> = { name: p.name.trim(), label: p.label || p.name, type: p.type, in: p.in, required: Boolean(p.required) };
        if (p.default !== undefined && p.default !== '') out.default = p.default;
        return out;
      }),
      responseMapping,
      defaultCacheTtlSec: Number(opForm.defaultCacheTtlSec) || 60,
      testArgs,
    };
  };

  const saveOp = async (srcId: string) => {
    setBusy(true);
    try {
      const { testArgs, ...payload } = buildOpPayload();
      void testArgs;
      if (opForm.id) {
        await apiPatch(`/api/datasources/${srcId}/operations/${opForm.id}`, payload);
      } else {
        await apiPost(`/api/datasources/${srcId}/operations`, payload);
      }
      setOpFormSrcId('');
      setOpForm(EMPTY_OP_FORM);
      await invalidate();
      toast('接口已加入该数据源的白名单');
    } catch (err: any) {
      toast(err.message || '保存接口失败', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const testOpForm = async (srcId: string) => {
    setOpTesting(true);
    setOpTestRes((prev) => ({ ...prev, __form: null }));
    try {
      const payload = buildOpPayload();
      const res = await apiPost(`/api/datasources/${srcId}/operations/test`, payload);
      setOpTestRes((prev) => ({ ...prev, __form: res }));
    } catch (err: any) {
      setOpTestRes((prev) => ({ ...prev, __form: { ok: false, message: err.message || '测试失败' } }));
    } finally {
      setOpTesting(false);
    }
  };

  const doDelete = async (kind: 'src' | 'op', srcId: string, id: string, force = false) => {
    try {
      const url = kind === 'src'
        ? `/api/datasources/${id}?force=${force}`
        : `/api/datasources/${srcId}/operations/${id}?force=${force}`;
      await apiDelete(url);
      await invalidate();
      toast('已删除');
    } catch (err: any) {
      if (err.status === 409 && err.detail?.usedByCards) {
        setInUseConfirm({
          message: err.message,
          usedByCards: err.detail.usedByCards,
          retry: () => doDelete(kind, srcId, id, true),
        });
      } else {
        toast(err.message || '删除失败', { type: 'error' });
      }
    }
  };

  const toggleOpEnabled = async (srcId: string, op: OperationItem) => {
    try {
      await apiPatch(`/api/datasources/${srcId}/operations/${op.id}`, { enabled: !op.enabled });
      await loadOps(srcId);
    } catch (err: any) {
      toast(err.message || '操作失败', { type: 'error' });
    }
  };

  const updateParam = (idx: number, key: keyof ParamSpec, val: any) => {
    setOpForm((prev) => ({
      ...prev,
      paramsSchema: prev.paramsSchema.map((p, i) => (i === idx ? { ...p, [key]: val } : p)),
    }));
  };

  return (
    <div className="p-6 space-y-4">
      <div className="rounded-xl bg-neutral-50 border border-neutral-200/80 p-3.5 text-xs text-neutral-600 space-y-1">
        <div className="font-medium text-neutral-900">自定义数据源与接口白名单（统一数据网关）</div>
        <p className="text-[11px] leading-relaxed">
          每个连接下显式登记允许取数的接口、参数契约和 JMESPath 字段映射；卡片只能绑定已登记的接口名与声明过的参数，不能修改 URL、方法或密钥。wmshare 请在左侧「Wmshare 数据源」单独配置。
        </p>
      </div>

      <div className="flex justify-end gap-2">
        <AiConfigFromTextButton mode="custom" className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100 text-xs font-medium flex items-center gap-1.5 cursor-pointer" />
        <button type="button" onClick={openCreateSrc} data-testid="ds-create-btn" className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium flex items-center gap-1 cursor-pointer">
          <Plus size={12} /> 新建数据源连接
        </button>
      </div>

      {srcFormOpen && (
        <div className="rounded-xl border border-neutral-300 bg-white p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-neutral-900">{editingSrc ? `编辑数据源：${editingSrc.name}` : '新建数据源连接'}</div>
            <div className="flex rounded-lg bg-neutral-100 p-0.5 text-xs">
              {(['http', 'static'] as const).map((t) => (
                <button key={t} type="button" disabled={Boolean(editingSrc)} onClick={() => setSrcType(t)} className={`px-3 py-1 rounded-md ${srcType === t ? 'bg-white font-medium shadow-sm' : 'text-neutral-500'} disabled:opacity-60`}>
                  {t === 'http' ? 'HTTP 接口' : '静态 JSON/CSV'}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">名称</label>
              <input value={srcName} onChange={(e) => setSrcName(e.target.value)} placeholder="如 公共天气接口" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs outline-none" />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">Base URL</label>
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
            </div>
          </div>

          {srcType === 'http' ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-700 mb-1">鉴权方式</label>
                  <select
                    value={authType}
                    onChange={(e) => {
                      const next = e.target.value;
                      setAuthType(next);
                      if (next === 'api_key_query' && (authKeyName === 'X-API-KEY' || !authKeyName)) setAuthKeyName('api_key');
                      if (next === 'api_key_header' && (authKeyName === 'api_key' || !authKeyName)) setAuthKeyName('X-API-KEY');
                      setClearSecret(false);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs bg-white"
                    data-testid="ds-auth-type-select"
                  >
                    {AUTH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
                {(authType === 'api_key_header' || authType === 'api_key_query') && (
                  <div>
                    <label className="block text-[11px] font-medium text-neutral-700 mb-1">{authType === 'api_key_header' ? 'Header 名称' : 'Query 参数名'}</label>
                    <input value={authKeyName} onChange={(e) => setAuthKeyName(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                  </div>
                )}
              </div>
              {authType === 'none' ? (
                <div className="text-[11px] text-neutral-500 bg-neutral-50 rounded-lg px-3 py-2">公开接口无需填写密钥，直接请求上方 Base URL 对应的服务。</div>
              ) : (
                <div className="rounded-xl bg-neutral-50/70 border border-neutral-200/70 p-3 space-y-2">
                  {authType === 'bearer' && (
                    <div>
                      <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                        访问令牌（Token）{editingSrc?.hasSecret && <span className="ml-2 text-emerald-700 font-normal">已配置，可覆盖</span>}
                      </label>
                      <input type="password" value={tokenValue} onChange={(e) => setTokenValue(e.target.value)} placeholder="直接粘贴你的 Token（不用写 Bearer 前缀）" data-testid="ds-token-input" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-mono outline-none" />
                      <p className="text-[10px] text-neutral-500 mt-1">系统会自动拼成请求头 <code className="font-mono">Authorization: Bearer 你的Token</code>。</p>
                    </div>
                  )}

                  {(authType === 'api_key_header' || authType === 'api_key_query') && (
                    <div>
                      <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                        API Key 密钥值{editingSrc?.hasSecret && <span className="ml-2 text-emerald-700 font-normal">已配置，可覆盖</span>}
                      </label>
                      <input type="password" value={tokenValue} onChange={(e) => setTokenValue(e.target.value)} placeholder="直接粘贴你的 API Key" data-testid="ds-token-input" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-mono outline-none" />
                      <p className="text-[10px] text-neutral-500 mt-1">
                        {authType === 'api_key_header'
                          ? `系统会自动把密钥放到请求头 ${authKeyName || 'X-API-KEY'} 中发送。`
                          : `系统会自动把密钥拼到 URL 查询参数 ${authKeyName || 'api_key'}=... 中发送。`}
                      </p>
                    </div>
                  )}

                  {authType === 'basic' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-neutral-700 mb-1">用户名（username）</label>
                        <input type="text" value={basicUsername} onChange={(e) => setBasicUsername(e.target.value)} placeholder="登录账号" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs outline-none" />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-neutral-700 mb-1">密码（password）</label>
                        <input type="password" value={basicPassword} onChange={(e) => setBasicPassword(e.target.value)} placeholder="登录密码" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-mono outline-none" />
                      </div>
                    </div>
                  )}

                  {authType === 'template' && (
                    <div className="space-y-2">
                      <div className="text-[11px] text-neutral-600">
                        自定义密钥项：左边填密钥名称，右边填对应的值。在下方接口的「请求模板」里用 <code className="font-mono">{'{{secret.密钥名}}'}</code> 引用（例如 <code className="font-mono">{'{{secret.apiKey}}'}</code>）。
                      </div>
                      {customSecretRows.map((row, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            value={row.key}
                            onChange={(e) => setCustomSecretRows((prev) => prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)))}
                            placeholder="密钥名 如 apiKey"
                            className="w-40 shrink-0 px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-mono outline-none"
                          />
                          <input
                            type="password"
                            value={row.value}
                            onChange={(e) => setCustomSecretRows((prev) => prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))}
                            placeholder={editingSrc?.secretKeys.includes(row.key) ? '已配置，留空保持不变；输入新值覆盖' : '粘贴对应的密钥值'}
                            className="flex-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-mono outline-none"
                          />
                          <button type="button" onClick={() => setCustomSecretRows((prev) => prev.filter((_, i) => i !== idx))} className="p-1 text-neutral-400 hover:text-red-600 cursor-pointer" title="移除这一行输入（不影响已保存密钥）">×</button>
                        </div>
                      ))}
                      <button type="button" onClick={() => setCustomSecretRows((prev) => [...prev, { key: '', value: '' }])} className="text-[11px] text-neutral-700 hover:text-neutral-900 cursor-pointer">+ 再加一个密钥项</button>
                    </div>
                  )}

                  {editingSrc?.hasSecret && (
                    <div className="flex items-center justify-between pt-1 border-t border-neutral-200/60 text-[10px]">
                      <span className="text-neutral-500">密钥仅加密保存在后端，界面不会回显原文</span>
                      <label className="text-red-600 flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" checked={clearSecret} onChange={(e) => { setClearSecret(e.target.checked); if (e.target.checked) setTokenValue(''); }} /> 清除全部已存密钥
                      </label>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">静态 JSON 或 CSV 数据</label>
              <textarea value={staticText} onChange={(e) => setStaticText(e.target.value)} rows={4} className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
            </div>
          )}

          <div className="flex flex-wrap gap-4 text-[11px] text-neutral-600">
            <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={allowPrivate} onChange={(e) => setAllowPrivate(e.target.checked)} /> 允许访问内网 / 本机回环地址</label>
            <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={allowHttp} onChange={(e) => setAllowHttp(e.target.checked)} /> 允许使用非加密 HTTP 协议</label>
          </div>

          {srcTestRes && (
            <div className={`rounded-lg p-2.5 text-xs border ${srcTestRes.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
              {srcTestRes.message}{srcTestRes.hint ? `（${srcTestRes.hint}）` : ''}
            </div>
          )}

          <div className="flex justify-between pt-2 border-t border-neutral-100">
            {srcType === 'http' ? (
              <button type="button" disabled={srcTestLoading} onClick={testSrc} className="px-3 py-1.5 rounded-lg border border-neutral-200 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                {srcTestLoading ? <Loader2 size={12} className="animate-spin" /> : <PlugZap size={12} />} 测试基础地址
              </button>
            ) : <span />}
            <div className="flex gap-2">
              <button type="button" onClick={() => setSrcFormOpen(false)} className="px-3 py-1.5 rounded-lg border border-neutral-200 text-xs cursor-pointer">取消</button>
              <button type="button" disabled={busy} onClick={saveSrc} className="px-4 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium cursor-pointer disabled:opacity-50">保存连接</button>
            </div>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="text-xs text-neutral-500 text-center py-8">加载数据源中…</div>
      ) : list.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-200 p-8 text-center text-xs text-neutral-500">
          还没有自定义数据源。点击上方「新建数据源连接」手动添加，或在 AI 对话里直接描述你要接入的接口由 AI 帮你配置。
        </div>
      ) : (
        <div className="space-y-2.5">
          {list.map((s) => {
            const open = expandedSrcId === s.id;
            const ops = opsMap[s.id] || [];
            return (
              <div key={s.id} className={`rounded-xl border ${s.enabled ? 'border-neutral-200 bg-white' : 'bg-neutral-50/60 border-neutral-200/70'}`}>
                <div className="p-3.5 flex items-start gap-3">
                  <div className="mt-0.5 text-neutral-400"><Server size={16} /></div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-neutral-900">{s.name}</span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-neutral-100 border border-neutral-200 text-neutral-600">{s.type.toUpperCase()}</span>
                      {s.origin === 'agent' && <span className="px-1.5 py-0.5 rounded text-[10px] bg-sky-50 border border-sky-200 text-sky-700">AI 接入</span>}
                      <span className="text-[10px] text-neutral-500">{s.type === 'http' ? `${s.operationCount} 个白名单接口` : '静态数据'}</span>
                      {s.hasSecret && <span className="text-[10px] text-emerald-700">密钥已加密</span>}
                    </div>
                    <p className="text-[11px] text-neutral-500 font-mono truncate mt-1">{s.baseUrl || (s.type === 'static' ? '本地静态数据' : '')}</p>
                    <div className="flex flex-wrap items-center gap-3 mt-2">
                      {s.type === 'http' && (
                        <button type="button" onClick={() => toggleExpand(s.id)} className="text-[11px] text-neutral-700 hover:text-neutral-900 flex items-center gap-0.5 cursor-pointer">
                          {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {open ? '收起接口白名单' : '管理接口白名单'}
                        </button>
                      )}
                      <button type="button" onClick={() => openEditSrc(s)} className="text-[11px] text-neutral-700 hover:text-neutral-900 cursor-pointer">编辑</button>
                      <button type="button" onClick={() => setDeleteTarget({ kind: 'src', srcId: s.id, id: s.id, name: s.name })} className="text-[11px] text-red-600 flex items-center gap-1 cursor-pointer"><Trash2 size={11} /> 删除</button>
                    </div>
                  </div>
                  <button type="button" onClick={async () => { await apiPatch(`/api/datasources/${s.id}`, { enabled: !s.enabled }); await invalidate(); }} className={`shrink-0 relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer ${s.enabled ? 'bg-neutral-900' : 'bg-neutral-300'}`} title={s.enabled ? '停用' : '启用'}>
                    <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${s.enabled ? 'translate-x-4.5' : 'translate-x-1'}`} />
                  </button>
                </div>

                {open && s.type === 'http' && (
                  <div className="border-t border-neutral-100 px-4 py-3 space-y-2.5 bg-neutral-50/40 rounded-b-xl">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-neutral-800">接口白名单（{ops.length}）</span>
                      <button type="button" onClick={() => openOpForm(s.id)} className="px-2.5 py-1 rounded-lg bg-neutral-900 text-white text-[11px] cursor-pointer flex items-center gap-1"><Plus size={11} /> 新增接口</button>
                    </div>

                    {ops.map((op) => (
                      <div key={op.id} className="rounded-lg border border-neutral-200 bg-white p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${op.method === 'GET' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{op.method}</span>
                            <span className="font-semibold text-neutral-900">{op.label || op.operation}</span>
                            <code className="text-[10px] text-neutral-500 font-mono truncate">{op.operation} · {op.path || '/'}</code>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button type="button" onClick={() => toggleOpEnabled(s.id, op)} className={`text-[10px] px-2 py-0.5 rounded cursor-pointer ${op.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-neutral-100 text-neutral-500'}`}>{op.enabled ? '已启用' : '已停用'}</button>
                            <button type="button" onClick={() => openOpForm(s.id, op)} className="text-[11px] text-neutral-600 cursor-pointer">编辑</button>
                            <button type="button" onClick={() => setDeleteTarget({ kind: 'op', srcId: s.id, id: op.id, name: op.label })} className="text-[11px] text-red-600 cursor-pointer">删除</button>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1 text-[10px] text-neutral-500">
                          {(op.paramsSchema || []).map((p) => (
                            <span key={p.name} className="px-1.5 py-0.5 bg-neutral-100 rounded font-mono">{p.name}{p.required ? '*' : ''} ({p.type})</span>
                          ))}
                        </div>
                      </div>
                    ))}

                    {opFormSrcId === s.id && (
                      <div className="rounded-xl border border-neutral-300 bg-white p-3.5 space-y-2.5 shadow-sm">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold">{opForm.id ? '编辑接口' : '新增白名单接口'}</span>
                          <button type="button" onClick={() => setOpFormSrcId('')} className="text-neutral-400 hover:text-neutral-700 cursor-pointer"><X size={14} /></button>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[10px] font-medium text-neutral-600 mb-1">标识 operation</label>
                            <input value={opForm.operation} onChange={(e) => setOpForm({ ...opForm, operation: e.target.value })} placeholder="daily_forecast" className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono" />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-neutral-600 mb-1">中文名称</label>
                            <input value={opForm.label} onChange={(e) => setOpForm({ ...opForm, label: e.target.value })} placeholder="每日天气预报" className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs" />
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[10px] font-medium text-neutral-600 mb-1">方法</label>
                              <select value={opForm.method} onChange={(e) => setOpForm({ ...opForm, method: e.target.value })} className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs bg-white">
                                <option value="GET">GET</option><option value="POST">POST</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[10px] font-medium text-neutral-600 mb-1">默认缓存秒</label>
                              <input value={opForm.defaultCacheTtlSec} onChange={(e) => setOpForm({ ...opForm, defaultCacheTtlSec: e.target.value })} className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono" />
                            </div>
                          </div>
                        </div>
                        <div>
                          <label className="block text-[10px] font-medium text-neutral-600 mb-1">相对路径 path（支持 {'{paramName}'} 占位）</label>
                          <input value={opForm.path} onChange={(e) => setOpForm({ ...opForm, path: e.target.value })} placeholder="/v1/forecast/{city}" className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] font-medium text-neutral-600 mb-1">用途说明（帮助 AI 判断何时调用此接口）</label>
                          <input value={opForm.description} onChange={(e) => setOpForm({ ...opForm, description: e.target.value })} placeholder="查询指定城市未来每日最高/最低气温与天气状况" className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs" />
                        </div>

                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-[10px] font-medium text-neutral-600">参数契约（未声明的参数调用时会被拒绝）</label>
                            <button type="button" onClick={() => setOpForm({ ...opForm, paramsSchema: [...opForm.paramsSchema, { name: '', label: '', type: 'string', in: 'query', required: false }] })} className="text-[11px] text-neutral-800 cursor-pointer">+ 加参数</button>
                          </div>
                          <div className="space-y-1.5">
                            {opForm.paramsSchema.map((p, idx) => (
                              <div key={idx} className="grid grid-cols-12 gap-1.5 items-center text-xs">
                                <input value={p.name} onChange={(e) => updateParam(idx, 'name', e.target.value)} placeholder="参数名" className="col-span-2 px-1.5 py-1 rounded border border-neutral-200 font-mono text-[11px]" />
                                <select value={p.type} onChange={(e) => updateParam(idx, 'type', e.target.value)} className="col-span-2 px-1 py-1 rounded border border-neutral-200 text-[11px] bg-white">
                                  <option value="string">string</option><option value="number">number</option><option value="integer">integer</option><option value="boolean">boolean</option>
                                </select>
                                <select value={p.in} onChange={(e) => updateParam(idx, 'in', e.target.value)} className="col-span-2 px-1 py-1 rounded border border-neutral-200 text-[11px] bg-white">
                                  <option value="query">query</option><option value="path">path</option><option value="body">body</option>
                                </select>
                                <input value={p.default ?? ''} onChange={(e) => updateParam(idx, 'default', e.target.value || undefined)} placeholder="默认值" className="col-span-3 px-1.5 py-1 rounded border border-neutral-200 text-[11px]" />
                                <label className="col-span-2 text-[10px] flex items-center gap-1"><input type="checkbox" checked={p.required} onChange={(e) => updateParam(idx, 'required', e.target.checked)} /> 必填</label>
                                <button type="button" onClick={() => setOpForm({ ...opForm, paramsSchema: opForm.paramsSchema.filter((_, i) => i !== idx) })} className="col-span-1 text-red-500 text-xs cursor-pointer">×</button>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label className="block text-[10px] font-medium text-neutral-600 mb-1">固定请求模板 JSON（支持 {'{{secret.token}}'}、{'{{param.xxx}}'}）</label>
                          <textarea value={opForm.requestTemplateText} onChange={(e) => setOpForm({ ...opForm, requestTemplateText: e.target.value })} rows={4} className="w-full px-2.5 py-2 rounded-lg border border-neutral-200 text-xs font-mono leading-relaxed" />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[10px] font-medium text-neutral-600 mb-1">JMESPath 列表路径 recordsPath</label>
                            <input value={opForm.recordsPath} onChange={(e) => setOpForm({ ...opForm, recordsPath: e.target.value })} placeholder="data.list 或 items（留空自动推断）" className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono" />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-neutral-600 mb-1">JMESPath 单对象路径 valuePath</label>
                            <input value={opForm.valuePath} onChange={(e) => setOpForm({ ...opForm, valuePath: e.target.value })} placeholder="data.current（可选）" className="w-full px-2 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono" />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[10px] font-medium text-neutral-600 mb-1">输出列定义 JSON（可选，声明后只输出这些列并设置中文名）</label>
                          <textarea value={opForm.columnsText} onChange={(e) => setOpForm({ ...opForm, columnsText: e.target.value })} rows={5} placeholder='[\n  {"key": "city", "label": "城市"},\n  {"key": "temp", "label": "气温", "unit": "°C"}\n]' className="w-full px-2.5 py-2 rounded-lg border border-neutral-200 text-xs font-mono leading-relaxed" />
                        </div>
                        <div>
                          <label className="block text-[10px] font-medium text-neutral-600 mb-1">测试参数 testArgs（JSON）</label>
                          <textarea value={opForm.testArgsText} onChange={(e) => setOpForm({ ...opForm, testArgsText: e.target.value })} rows={3} placeholder='{\n  "city": "Beijing"\n}' className="w-full px-2.5 py-2 rounded-lg border border-neutral-200 text-xs font-mono leading-relaxed" />
                        </div>

                        {opTestRes.__form && (
                          <div className={`rounded-lg p-2.5 text-[11px] border space-y-1.5 ${opTestRes.__form.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
                            <div>{opTestRes.__form.message}{opTestRes.__form.hint ? `：${opTestRes.__form.hint}` : ''}</div>
                            {opTestRes.__form.ok && opTestRes.__form.sampleRows?.length > 0 && (
                              <pre className="bg-white/80 rounded p-2 overflow-x-auto font-mono text-[10px] text-neutral-700 max-h-32">{JSON.stringify(opTestRes.__form.sampleRows, null, 1)}</pre>
                            )}
                          </div>
                        )}

                        <div className="flex justify-between pt-1.5">
                          <button type="button" disabled={opTesting} onClick={() => testOpForm(s.id)} className="px-3 py-1.5 rounded-lg border border-neutral-200 text-xs cursor-pointer flex items-center gap-1 disabled:opacity-50">
                            {opTesting && <Loader2 size={11} className="animate-spin" />} 测试此接口
                          </button>
                          <div className="flex gap-2">
                            <button type="button" onClick={() => setOpFormSrcId('')} className="px-3 py-1.5 rounded-lg border border-neutral-200 text-xs cursor-pointer">取消</button>
                            <button type="button" disabled={busy} onClick={() => saveOp(s.id)} className="px-4 py-1.5 rounded-lg bg-neutral-900 text-white text-xs cursor-pointer disabled:opacity-50">保存接口</button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="确认删除"
        description={deleteTarget ? `确定删除「${deleteTarget.name}」吗？` : ''}
        confirmText="删除"
        danger
        onConfirm={async () => {
          if (!deleteTarget) return;
          const t = deleteTarget;
          setDeleteTarget(null);
          await doDelete(t.kind, t.srcId, t.id);
        }}
        onClose={() => setDeleteTarget(null)}
      />

      {inUseConfirm && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4" onClick={() => setInUseConfirm(null)}>
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-neutral-200 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="text-sm font-semibold text-neutral-900">该资源正在被卡片使用</div>
            <p className="text-xs text-neutral-600">{inUseConfirm.message}</p>
            <div className="flex flex-wrap gap-1.5">
              {inUseConfirm.usedByCards.map((n) => <span key={n} className="px-2 py-0.5 rounded bg-neutral-100 text-[11px] text-neutral-700">{n}</span>)}
            </div>
            <p className="text-[11px] text-red-600">确认删除后，这些卡片会显示取数异常（不会白屏），你可以稍后在卡片上让 AI 重新绑定其他接口。</p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setInUseConfirm(null)} className="px-3 py-1.5 rounded-lg border border-neutral-200 text-xs cursor-pointer">取消</button>
              <button type="button" onClick={() => { const fn = inUseConfirm.retry; setInUseConfirm(null); fn(); }} className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs cursor-pointer">仍然删除</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

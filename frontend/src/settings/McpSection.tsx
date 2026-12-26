import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Loader2, PlugZap, Plus, Server, Terminal, Trash2, Upload } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../api/client';
import { ConfirmDialog } from '../components/Modal';
import { useToast } from '../components/Toast';
import { formatKeyValueLines, parseArgsLines, parseKeyValueLines } from './mcpConfigFormat';
import { AiConfigFromTextButton } from './AiConfigFromTextButton';

interface McpServerItem {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  args: string[];
  cwd: string;
  url: string;
  env: Record<string, string>;
  headers: Record<string, string>;
  secretEnvKeys: string[];
  secretHeaderKeys: string[];
  enabled: boolean;
  exposure: string;
  timeoutSec: number;
  allowInsecureHttp: boolean;
  description: string;
}

interface TestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  tools?: string[];
}

interface FormState {
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  argsText: string;
  cwd: string;
  url: string;
  envText: string;
  headersText: string;
  secretEnvText: string;
  secretHeadersText: string;
  exposure: string;
  timeoutSec: string;
  allowInsecureHttp: boolean;
  description: string;
  clearSecretEnv: boolean;
  clearSecretHeaders: boolean;
}

const EMPTY_FORM: FormState = {
  name: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  cwd: '',
  url: '',
  envText: '',
  headersText: '',
  secretEnvText: '',
  secretHeadersText: '',
  exposure: 'direct',
  timeoutSec: '60',
  allowInsecureHttp: false,
  description: '',
  clearSecretEnv: false,
  clearSecretHeaders: false,
};

const EXPOSURE_OPTIONS = [
  { value: 'direct', label: 'direct（直接声明给模型，推荐）', desc: '工具直接出现在模型工具列表，聊天卡片中显示具名工具调用。' },
  { value: 'deferred', label: 'deferred（先搜索后调用）', desc: '适合工具很多的 MCP 服务：模型先用 tool_search 检索相关工具再调用，节省上下文。' },
  { value: 'codemode', label: 'codemode（代码编排调用）', desc: '适合需要连续组合多个调用的场景：模型通过沙箱脚本调用工具，结果过滤后返回。' },
];

function serverSummary(row: McpServerItem): string {
  if (row.transport === 'http') return row.url;
  return [row.command, ...(row.args || [])].join(' ');
}

export function McpSection({ active }: { active: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({
    queryKey: ['agentMcpServers'],
    queryFn: () => apiGet<McpServerItem[]>('/api/agent/mcp-servers'),
    enabled: active,
  });

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingRow, setEditingRow] = useState<McpServerItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState('');
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
  const [formTest, setFormTest] = useState<TestResult | null>(null);
  const [formTesting, setFormTesting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<McpServerItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importOverwrite, setImportOverwrite] = useState(false);
  const [importing, setImporting] = useState(false);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['agentMcpServers'] });
  const setField = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((prev) => ({ ...prev, [k]: v }));

  const buildPayload = () => {
    const payload: Record<string, any> = {
      name: form.name.trim(),
      transport: form.transport,
      command: form.transport === 'stdio' ? form.command.trim() : '',
      args: form.transport === 'stdio' ? parseArgsLines(form.argsText) : [],
      cwd: form.transport === 'stdio' ? form.cwd.trim() : '',
      url: form.transport === 'http' ? form.url.trim() : '',
      env: form.transport === 'stdio' ? parseKeyValueLines(form.envText) : {},
      headers: form.transport === 'http' ? parseKeyValueLines(form.headersText) : {},
      exposure: form.exposure,
      timeoutSec: Number(form.timeoutSec) || 60,
      allowInsecureHttp: form.allowInsecureHttp,
      description: form.description.trim(),
    };
    if (editingRow) payload.id = editingRow.id;
    if (form.clearSecretEnv) payload.clearSecretEnv = true;
    if (form.clearSecretHeaders) payload.clearSecretHeaders = true;
    const sEnv = parseKeyValueLines(form.secretEnvText);
    const sHeaders = parseKeyValueLines(form.secretHeadersText);
    if (Object.keys(sEnv).length > 0) payload.secretEnv = sEnv;
    if (Object.keys(sHeaders).length > 0) payload.secretHeaders = sHeaders;
    return payload;
  };

  const openCreate = () => {
    setEditingId('');
    setEditingRow(null);
    setForm(EMPTY_FORM);
    setFormTest(null);
    setFormOpen(true);
  };

  const openEdit = (row: McpServerItem) => {
    setEditingId(row.id);
    setEditingRow(row);
    setForm({
      name: row.name,
      transport: row.transport,
      command: row.command || '',
      argsText: (row.args || []).join('\n'),
      cwd: row.cwd || '',
      url: row.url || '',
      envText: formatKeyValueLines(row.env),
      headersText: formatKeyValueLines(row.headers),
      secretEnvText: '',
      secretHeadersText: '',
      exposure: row.exposure || 'direct',
      timeoutSec: String(row.timeoutSec || 60),
      allowInsecureHttp: Boolean(row.allowInsecureHttp),
      description: row.description || '',
      clearSecretEnv: false,
      clearSecretHeaders: false,
    });
    setFormTest(null);
    setFormOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload = buildPayload();
      if (editingId) {
        const patch: Record<string, any> = { ...payload };
        delete patch.id;
        if (!('secretEnv' in patch)) delete patch.secretEnv;
        if (!('secretHeaders' in patch)) delete patch.secretHeaders;
        await apiPatch(`/api/agent/mcp-servers/${editingId}`, patch);
      } else {
        await apiPost('/api/agent/mcp-servers', payload);
      }
      await invalidate();
      setFormOpen(false);
      toast('MCP 服务配置已保存，下一条 Agent 消息自动生效');
    } catch (err: any) {
      toast(err.message || '保存失败', { type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const runRowTest = async (row: McpServerItem) => {
    setTestingId(row.id);
    try {
      const res = await apiPost<TestResult>('/api/agent/mcp-servers/test', { id: row.id });
      setTestResults((prev) => ({ ...prev, [row.id]: res }));
    } catch (err: any) {
      setTestResults((prev) => ({ ...prev, [row.id]: { ok: false, message: err.message || '测试失败' } }));
    } finally {
      setTestingId('');
    }
  };

  const runFormTest = async () => {
    setFormTesting(true);
    setFormTest(null);
    try {
      const payload = buildPayload();
      const res = await apiPost<TestResult>('/api/agent/mcp-servers/test', payload);
      setFormTest(res);
    } catch (err: any) {
      setFormTest({ ok: false, message: err.message || '测试请求失败' });
    } finally {
      setFormTesting(false);
    }
  };

  const toggleEnabled = async (row: McpServerItem) => {
    try {
      await apiPatch(`/api/agent/mcp-servers/${row.id}`, { enabled: !row.enabled });
      await invalidate();
      toast(row.enabled ? `已停用 ${row.name}` : `已启用 ${row.name}，下一条 Agent 消息自动连接`);
    } catch (err: any) {
      toast(err.message || '操作失败', { type: 'error' });
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiDelete(`/api/agent/mcp-servers/${deleteTarget.id}`);
      await invalidate();
      toast(`已移除 MCP 服务 ${deleteTarget.name}`);
      setDeleteTarget(null);
    } catch (err: any) {
      toast(err.message || '删除失败', { type: 'error' });
    }
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      const res = await apiPost<{ imported: McpServerItem[] }>('/api/agent/mcp-servers/import', {
        configJson: importText,
        overwrite: importOverwrite,
      });
      await invalidate();
      setImportText('');
      setImportOpen(false);
      toast(`成功导入 ${res.imported.length} 个 MCP 服务`);
    } catch (err: any) {
      toast(err.message || '导入失败', { type: 'error' });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="p-6 space-y-4">
      <div className="rounded-xl bg-neutral-50 border border-neutral-200/80 p-3.5 text-xs text-neutral-600 space-y-1.5 leading-relaxed">
        <div className="flex items-center gap-2 font-medium text-neutral-900">
          <Server size={14} /> MCP 服务（Model Context Protocol）
        </div>
        <p>
          基于 Pi 官方内置 MCP 客户端（支持 stdio 子进程与 streamable HTTP）。工具命名为 <code className="font-mono">mcp__服务名__工具名</code>，修改配置后下一条消息自动生效。
        </p>
        <p className="text-neutral-500">
          安全说明：密钥类环境变量/请求头采用 Fernet 加密存储，运行时仅以环境变量引用下发；已禁用 <code className="font-mono">!命令</code> 执行语法；后台交互确认弹窗会自动取消以防卡死。本地 stdio 服务会在你的电脑上启动子进程，请只添加可信来源。
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setImportOpen((v) => !v)}
          className="text-xs text-neutral-600 hover:text-neutral-900 flex items-center gap-1 cursor-pointer"
          data-testid="mcp-import-toggle"
        >
          {importOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />} 从现有客户端 JSON（mcpServers）导入
        </button>
        <div className="flex items-center gap-2">
          <AiConfigFromTextButton
            mode="mcp"
            buttonText="让 AI 帮我配置"
            className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100 text-xs font-medium cursor-pointer flex items-center gap-1.5"
          />
          <button
            type="button"
            onClick={openCreate}
            className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 cursor-pointer flex items-center gap-1.5"
            data-testid="mcp-create-btn"
          >
          <Plus size={13} /> 添加 MCP 服务
          </button>
        </div>
      </div>

      {importOpen && (
        <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 space-y-2.5">
          <p className="text-[11px] text-neutral-600">
            可直接粘贴 Claude Desktop / Cursor 的 <code className="font-mono">mcpServers</code> JSON 片段。字面值密钥会自动转入加密存储，<code className="font-mono">${'{'}VAR{'}'}</code> 引用保留。
          </p>
          <textarea
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            rows={7}
            placeholder={'{\n  "mcpServers": {\n    "filesystem": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:/data"]\n    }\n  }\n}'}
            className="w-full px-3 py-2 rounded-lg border border-neutral-200 bg-white text-xs font-mono outline-none focus:border-neutral-500"
          />
          <div className="flex items-center justify-between">
            <label className="text-[11px] text-neutral-600 flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={importOverwrite} onChange={(e) => setImportOverwrite(e.target.checked)} /> 覆盖同名已有服务
            </label>
            <button type="button" disabled={importing || !importText.trim()} onClick={handleImport} className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs cursor-pointer disabled:opacity-40 flex items-center gap-1">
              <Upload size={12} /> {importing ? '导入中…' : '解析并导入'}
            </button>
          </div>
        </div>
      )}

      {formOpen && (
        <div className="rounded-xl border border-neutral-300 bg-white p-4 space-y-3 shadow-sm" data-testid="mcp-form">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-neutral-900">{editingId ? `编辑 MCP 服务：${form.name}` : '添加 MCP 服务'}</div>
            <div className="flex rounded-lg bg-neutral-100 p-0.5 text-xs">
              {(['stdio', 'http'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setField('transport', t)}
                  className={`px-3 py-1 rounded-md cursor-pointer ${form.transport === t ? 'bg-white text-neutral-900 shadow-sm font-medium' : 'text-neutral-500'}`}
                >
                  {t === 'stdio' ? '本地命令 stdio' : '远程服务 HTTP'}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">服务标识 name（字母/数字/_/-）</label>
              <input value={form.name} onChange={(e) => setField('name', e.target.value)} placeholder="如 filesystem" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500" />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">工具暴露方式 exposure</label>
              <select value={form.exposure} onChange={(e) => setField('exposure', e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs bg-white outline-none">
                {EXPOSURE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>
          <p className="text-[11px] text-neutral-500 -mt-1.5">{EXPOSURE_OPTIONS.find((o) => o.value === form.exposure)?.desc}</p>

          {form.transport === 'stdio' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-700 mb-1">启动命令 command（单个可执行文件）</label>
                  <input value={form.command} onChange={(e) => setField('command', e.target.value)} placeholder="如 npx 或 uvx 或完整 exe 路径" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-700 mb-1">工作目录 cwd（可选）</label>
                  <input value={form.cwd} onChange={(e) => setField('cwd', e.target.value)} placeholder="留空则默认项目目录" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-neutral-700 mb-1">启动参数 args（每行一个参数）</label>
                <textarea value={form.argsText} onChange={(e) => setField('argsText', e.target.value)} rows={3} placeholder={'-y\n@modelcontextprotocol/server-filesystem\nD:/data'} className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-700 mb-1">普通环境变量（每行 KEY=VALUE）</label>
                  <textarea value={form.envText} onChange={(e) => setField('envText', e.target.value)} rows={3} placeholder="LOG_LEVEL=info" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                    密钥环境变量（加密存储）{editingRow && editingRow.secretEnvKeys.length > 0 ? `· 已存 ${editingRow.secretEnvKeys.join(', ')}` : ''}
                  </label>
                  <textarea value={form.secretEnvText} onChange={(e) => setField('secretEnvText', e.target.value)} rows={3} placeholder={editingRow?.secretEnvKeys.length ? '留空保持不变；填 KEY=新值 覆盖该项' : 'API_TOKEN=xxx'} className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                  {editingRow && editingRow.secretEnvKeys.length > 0 && (
                    <div className="mt-1 space-y-0.5">
                      <p className="text-[10px] text-neutral-500">未列出的已存密钥保持不变；填 KEY=（空值）可删除单项</p>
                      <label className="text-[10px] text-red-600 flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" checked={form.clearSecretEnv} onChange={(e) => setField('clearSecretEnv', e.target.checked)} /> 清空全部已存密钥环境变量
                      </label>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-neutral-700 mb-1">Streamable HTTP 地址 url</label>
                <input value={form.url} onChange={(e) => setField('url', e.target.value)} placeholder="https://example.com/mcp 或 http://127.0.0.1:9000/mcp" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-700 mb-1">普通请求头（每行 Key=Value）</label>
                  <textarea value={form.headersText} onChange={(e) => setField('headersText', e.target.value)} rows={3} placeholder="X-Client=wmcanvas" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                    敏感请求头（加密存储）{editingRow && editingRow.secretHeaderKeys.length > 0 ? `· 已存 ${editingRow.secretHeaderKeys.join(', ')}` : ''}
                  </label>
                  <textarea value={form.secretHeadersText} onChange={(e) => setField('secretHeadersText', e.target.value)} rows={3} placeholder={editingRow?.secretHeaderKeys.length ? '留空保持不变；填 Key=新值 覆盖该项' : 'Authorization=Bearer sk-xxx'} className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                  {editingRow && editingRow.secretHeaderKeys.length > 0 && (
                    <div className="mt-1 space-y-0.5">
                      <p className="text-[10px] text-neutral-500">未列出的已存请求头保持不变；填 Key=（空值）可删除单项</p>
                      <label className="text-[10px] text-red-600 flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" checked={form.clearSecretHeaders} onChange={(e) => setField('clearSecretHeaders', e.target.checked)} /> 清空全部已存敏感请求头
                      </label>
                    </div>
                  )}
                </div>
              </div>
              <label className="text-[11px] text-neutral-600 flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={form.allowInsecureHttp} onChange={(e) => setField('allowInsecureHttp', e.target.checked)} /> 允许非本机回环的不安全 HTTP 地址（仅限可信内网）
              </label>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 items-center">
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">单行说明 description（帮助模型理解用途）</label>
              <input value={form.description} onChange={(e) => setField('description', e.target.value)} placeholder="如：本地文件目录读写工具" className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs outline-none" />
            </div>
            <div className="w-24 justify-self-end">
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">超时（秒）</label>
              <input value={form.timeoutSec} onChange={(e) => setField('timeoutSec', e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
            </div>
          </div>

          {formTest && (
            <div className={`rounded-lg p-3 text-xs border space-y-1.5 ${formTest.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`} data-testid="mcp-form-test-result">
              <div className="font-medium">{formTest.ok ? '连接测试通过' : '连接测试失败'}：{formTest.message} {formTest.latencyMs != null && `(${formTest.latencyMs}ms)`}</div>
              {formTest.tools && formTest.tools.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {formTest.tools.map((t) => <code key={t} className="px-1.5 py-0.5 rounded bg-white/80 border border-emerald-200 text-[10px] font-mono">{t}</code>)}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-between gap-2 pt-2 border-t border-neutral-100">
            <button type="button" disabled={formTesting} onClick={runFormTest} className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-medium hover:bg-neutral-50 cursor-pointer disabled:opacity-50 flex items-center gap-1.5">
              {formTesting ? <Loader2 size={13} className="animate-spin" /> : <PlugZap size={13} />} 测试连接
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={() => setFormOpen(false)} className="px-3 py-1.5 rounded-lg border border-neutral-200 text-xs cursor-pointer hover:bg-neutral-50">取消</button>
              <button type="button" disabled={saving} onClick={handleSave} className="px-4 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium cursor-pointer disabled:opacity-50" data-testid="mcp-save-btn">
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="text-xs text-neutral-500 py-10 text-center">加载 MCP 服务列表…</div>
      ) : (
        <div className="space-y-2.5" data-testid="mcp-list">
          {(data || []).length === 0 && (
            <div className="rounded-xl border border-dashed border-neutral-200 p-8 text-center text-xs text-neutral-500 space-y-1.5">
              <p>尚未添加 MCP 服务</p>
              <p className="text-[11px] text-neutral-400">添加一个本地 stdio 或远程 HTTP 的 MCP 服务后，Agent 即可在对话中调用它的工具（工具名以 mcp__ 开头）。</p>
            </div>
          )}
          {(data || []).map((row) => {
            const tr = testResults[row.id];
            return (
              <div key={row.id} className={`rounded-xl border ${row.enabled ? 'border-neutral-200 bg-white' : 'border-neutral-200/70 bg-neutral-50/60'}`}>
                <div className="p-3.5 flex items-start gap-3">
                  <div className="mt-0.5 text-neutral-400">{row.transport === 'stdio' ? <Terminal size={16} /> : <Server size={16} />}</div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-neutral-900 font-mono">{row.name}</span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-neutral-100 text-neutral-600 border border-neutral-200">{row.transport === 'stdio' ? 'stdio' : 'HTTP'}</span>
                      <span className="text-[10px] text-neutral-500">{row.exposure}</span>
                      {(row.secretEnvKeys.length > 0 || row.secretHeaderKeys.length > 0) && <span className="text-[10px] text-emerald-700">已加密存密钥</span>}
                    </div>
                    <p className="text-[11px] text-neutral-500 font-mono truncate mt-1" title={serverSummary(row)}>{serverSummary(row)}</p>
                    {row.description && <p className="text-[11px] text-neutral-600 mt-1">{row.description}</p>}
                    <div className="flex flex-wrap items-center gap-3 mt-2.5">
                      <button type="button" onClick={() => openEdit(row)} className="text-[11px] text-neutral-700 hover:text-neutral-900 cursor-pointer">编辑</button>
                      <button type="button" disabled={testingId === row.id} onClick={() => runRowTest(row)} className="text-[11px] text-neutral-700 hover:text-neutral-900 flex items-center gap-1 cursor-pointer disabled:opacity-50">
                        {testingId === row.id && <Loader2 size={11} className="animate-spin" />} 测试连接
                      </button>
                      <button type="button" onClick={() => setDeleteTarget(row)} className="text-[11px] text-red-600 hover:text-red-700 flex items-center gap-1 cursor-pointer">
                        <Trash2 size={11} /> 删除
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleEnabled(row)}
                    className={`shrink-0 relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer ${row.enabled ? 'bg-neutral-900' : 'bg-neutral-300'}`}
                    title={row.enabled ? '点击停用' : '点击启用'}
                  >
                    <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${row.enabled ? 'translate-x-4.5' : 'translate-x-1'}`} />
                  </button>
                </div>
                {tr && (
                  <div className={`mx-3.5 mb-3 rounded-lg px-3 py-2 text-[11px] border ${tr.ok ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
                    <div>{tr.ok ? '测试通过' : '测试失败'}：{tr.message} {tr.latencyMs != null && `(${tr.latencyMs}ms)`}</div>
                    {tr.tools && tr.tools.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1.5">
                        {tr.tools.map((t) => <code key={t} className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-[10px] font-mono">{t}</code>)}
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
        title="移除 MCP 服务"
        description={`确定移除 MCP 服务「${deleteTarget?.name}」吗？保存的加密密钥也会一并删除。`}
        confirmText="删除"
        danger
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

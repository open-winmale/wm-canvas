import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, PlugZap, SquarePen } from 'lucide-react';
import { apiDelete, apiPatch, apiPost } from '../api/client';
import { useToast } from '../components/Toast';

export function DataSourcesSection() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data: list = [] } = useQuery({ queryKey: ['datasources'], queryFn: () => fetch('/api/datasources').then((r) => r.json()) });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [type, setType] = useState<'http' | 'static'>('http');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [method, setMethod] = useState('GET');
  const [headersText, setHeadersText] = useState('{}');
  const [token, setToken] = useState('');
  const [timeoutSec, setTimeoutSec] = useState(20);
  const [dataText, setDataText] = useState('[{"name":"示例A","value":12},{"name":"示例B","value":19}]');
  const [fmt, setFmt] = useState('json');
  const [testRes, setTestRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const resetForm = () => {
    setEditingId(null);
    setType('http');
    setName('');
    setUrl('');
    setMethod('GET');
    setHeadersText('{}');
    setToken('');
    setTimeoutSec(20);
    setDataText('[{"name":"示例A","value":12},{"name":"示例B","value":19}]');
    setFmt('json');
    setTestRes(null);
    setShowForm(true);
  };

  const startEdit = (row: any) => {
    setEditingId(row.id);
    setType(row.type);
    setName(row.name);
    setUrl(row.config?.url || '');
    setMethod(row.config?.method || 'GET');
    setHeadersText(JSON.stringify(row.config?.headers || {}, null, 2));
    setToken('');
    setTimeoutSec(row.config?.timeout || 20);
    setDataText(typeof row.config?.data === 'string' ? row.config.data : JSON.stringify(row.config?.data ?? '', null, 2));
    setFmt(row.config?.format || 'json');
    setTestRes(null);
    setShowForm(true);
  };

  const buildPayload = () => {
    let headers: Record<string, string> = {};
    if (headersText.trim()) headers = JSON.parse(headersText);
    const secret = token.trim() ? { token: token.trim() } : undefined;
    if (type === 'http') {
      return { type, name: name || 'HTTP 数据源', config: { url, method, headers, timeout: timeoutSec }, secret };
    }
    let parsedData: any = dataText;
    if (fmt === 'json') {
      try { parsedData = JSON.parse(dataText); } catch { throw new Error('静态 JSON 格式不正确'); }
    }
    return { type, name: name || '静态数据源', config: { data: parsedData, format: fmt === 'csv' ? 'csv' : 'json' }, secret: undefined };
  };

  const handleSave = async () => {
    setBusy(true);
    try {
      const payload = buildPayload();
      if (editingId) await apiPatch(`/api/datasources/${editingId}`, payload);
      else await apiPost('/api/datasources', payload);
      await queryClient.invalidateQueries({ queryKey: ['datasources'] });
      setShowForm(false);
      toast('数据源已保存', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '保存失败', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleTestForm = async () => {
    setBusy(true);
    try {
      const p = buildPayload();
      const res = await apiPost('/api/datasources/test', { type: p.type, config: p.config, secret: p.secret || undefined });
      setTestRes(res);
    } catch (err: any) {
      setTestRes({ ok: false, message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiDelete(`/api/datasources/${id}`);
      queryClient.invalidateQueries({ queryKey: ['datasources'] });
    } catch (err: any) {
      toast(err.message || '删除失败', { type: 'error' });
    }
  };

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-neutral-500">自定义 HTTP 接口或静态 JSON/CSV，可在卡片的「数据绑定」里选作来源。密钥在服务端加密存储。</p>
        <button type="button" onClick={resetForm} className="shrink-0 px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs flex items-center gap-1 cursor-pointer">
          <Plus size={12} /> 新建数据源
        </button>
      </div>

      {list.map((r: any) => (
        <div key={r.id} className="rounded-xl border border-neutral-200 p-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-neutral-900 flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded bg-neutral-100 font-mono text-[10px] uppercase">{r.type}</span>
              {r.name}
            </div>
            <div className="text-[11px] text-neutral-500 font-mono truncate mt-1">
              {r.type === 'http' ? `${r.config?.method || 'GET'} ${r.config?.url || ''}` : '静态数据'} {r.secretPreview ? `· ${r.secretPreview}` : ''}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => startEdit(r)} className="p-1.5 rounded-lg text-neutral-600 hover:bg-neutral-100 cursor-pointer" title="编辑">
              <SquarePen size={14} />
            </button>
            <button type="button" onClick={() => handleDelete(r.id)} className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 cursor-pointer" title="删除">
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ))}
      {!list.length && <div className="text-center text-xs text-neutral-400 py-4">尚未添加自定义数据源</div>}

      {showForm && (
        <div className="rounded-xl border border-neutral-200 bg-neutral-50/60 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">{editingId ? '编辑数据源' : '新建数据源'}</span>
            <button type="button" onClick={() => setShowForm(false)} className="text-xs text-neutral-500 cursor-pointer">收起</button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <select value={type} onChange={(e) => setType(e.target.value as any)} className="px-2 py-2 rounded-lg border border-neutral-200 text-xs bg-white">
              <option value="http">HTTP 接口</option>
              <option value="static">静态数据</option>
            </select>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="数据源名称" className="col-span-2 px-3 py-2 rounded-lg border border-neutral-200 text-xs outline-none" />
          </div>
          {type === 'http' ? (
            <>
              <div className="flex gap-2">
                <select value={method} onChange={(e) => setMethod(e.target.value)} className="w-24 px-2 py-2 rounded-lg border border-neutral-200 text-xs bg-white">
                  <option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option>
                </select>
                <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/data" className="flex-1 px-3 py-2 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
              </div>
              <input value={headersText} onChange={(e) => setHeadersText(e.target.value)} placeholder='非敏感 Headers JSON，如 {"Accept":"application/json"}' className="w-full px-3 py-2 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
              <div className="flex gap-2">
                <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={editingId ? 'Bearer Token（留空保持原值）' : 'Bearer Token（可选，加密存服务端）'} className="flex-1 px-3 py-2 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
                <input type="number" value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} className="w-20 px-2 py-2 rounded-lg border border-neutral-200 text-xs" title="超时秒数" />
              </div>
            </>
          ) : (
            <>
              <select value={fmt} onChange={(e) => setFmt(e.target.value)} className="px-2 py-1.5 rounded-lg border border-neutral-200 text-xs bg-white">
                <option value="json">JSON 格式</option><option value="csv">CSV 文本</option>
              </select>
              <textarea value={dataText} onChange={(e) => setDataText(e.target.value)} rows={5} className="w-full px-3 py-2 rounded-lg border border-neutral-200 text-xs font-mono outline-none" />
            </>
          )}
          {testRes && (
            <div className={`text-xs p-2.5 rounded-lg ${testRes.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
              {testRes.ok ? '连接测试成功' : testRes.message}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={handleTestForm} className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs cursor-pointer flex items-center gap-1">
              <PlugZap size={12} /> 测试
            </button>
            <button type="button" disabled={busy} onClick={handleSave} className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs cursor-pointer">保存</button>
          </div>
        </div>
      )}
    </div>
  );
}

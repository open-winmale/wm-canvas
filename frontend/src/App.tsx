import React, { useState } from 'react';
import { Navigate, useLocation, useNavigate, Routes, Route } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { LayoutGrid, Library, Plus, Settings } from 'lucide-react';
import { apiGet } from './api/client';
import { useUi } from './context/UiContext';
import { SettingsModal } from './settings/SettingsModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BoardPage } from './pages/BoardPage';
import { NewPageModal } from './pages/PageModals';
import { QuotaNoticeBanner, useActiveQuotaNotice } from './components/QuotaNoticeBanner';
import { TemplateLibraryPage } from './editor/TemplateLibraryPage';
import type { PageSummary } from './types/domain';

function IndexRedirect() {
  const { data: pages = [], isLoading } = useQuery({
    queryKey: ['pages'],
    queryFn: () => apiGet<PageSummary[]>('/api/pages'),
  });
  if (isLoading) return <div className="min-h-[50vh] flex items-center justify-center text-xs text-neutral-400">加载中…</div>;
  const defaultPage = pages.find((p) => p.id === 'page-main') || pages[0];
  return <Navigate to={`/p/${defaultPage?.id || 'page-main'}`} replace />;
}

export function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const { openSettings, boardFullscreen } = useUi();
  const [newPageOpen, setNewPageOpen] = useState(false);
  const quotaNotice = useActiveQuotaNotice();

  const { data: pages = [] } = useQuery({
    queryKey: ['pages'],
    queryFn: () => apiGet<PageSummary[]>('/api/pages'),
  });

  const { data: wmSettings } = useQuery({
    queryKey: ['wmshareSettings'],
    queryFn: () => apiGet<{ authMode: string }>('/api/settings/wmshare'),
    staleTime: 30_000,
  });

  const currentPageMatch = location.pathname.match(/^\/p\/([^/]+)/);
  const currentPageId = currentPageMatch ? currentPageMatch[1] : '';
  const isBoardRoute = location.pathname.startsWith('/p/');
  const isTemplateRoute = location.pathname.startsWith('/templates');

  return (
    <div className="min-h-screen flex flex-col">
      {!boardFullscreen && (
      <header className="h-14 sticky top-0 z-50 bg-white/95 backdrop-blur border-b border-neutral-200/90 px-4 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-5 min-w-0 flex-1">
          <button type="button" onClick={() => navigate('/')} className="flex items-center gap-2.5 cursor-pointer shrink-0">
            <img src="/logo.svg" alt="WmCanvas logo" className="w-8 h-8 rounded-lg shrink-0 block" />
            <span className="font-semibold text-[16px] tracking-tight text-neutral-900">WmCanvas</span>
          </button>

          <nav className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => navigate(pages[0] ? `/p/${pages[0].id}` : '/p/page-main')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${isBoardRoute ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-600 hover:bg-neutral-100'}`}
            >
              <LayoutGrid size={13} /> 看板
            </button>
            <button
              type="button"
              onClick={() => navigate('/templates')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${isTemplateRoute ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-600 hover:bg-neutral-100'}`}
            >
              <Library size={13} /> 模板库
            </button>
          </nav>

          <div className="flex items-center gap-1 overflow-x-auto max-w-[42vw]" style={{ scrollbarWidth: 'none' }}>
            {pages.map((p) => {
              const active = p.id === currentPageId;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => navigate(`/p/${p.id}`)}
                  className={`px-3 py-1.5 rounded-lg text-xs whitespace-nowrap cursor-pointer transition-colors ${
                    active && isBoardRoute ? 'bg-neutral-900 text-white font-medium' : 'text-neutral-600 hover:bg-neutral-100'
                  }`}
                >
                  {p.name}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setNewPageOpen(true)}
              title="新建页面"
              aria-label="新建页面"
              data-testid="topbar-new-page"
              className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer shrink-0"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {wmSettings && (
            <button
              type="button"
              onClick={() => openSettings('wmshare')}
              data-testid="wmshare-auth-badge"
              className={`hidden lg:flex items-center gap-1.5 text-[11px] px-2 py-1 rounded-full border cursor-pointer transition-colors ${
                quotaNotice
                  ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                  : 'text-neutral-500 bg-neutral-50 border-neutral-200/70 hover:bg-neutral-100'
              }`}
              title={quotaNotice ? '数据额度异常，点击打开 Wmshare 凭证设置' : '数据通过后端 Python SDK 直连，点击配置凭证'}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${quotaNotice ? 'bg-red-500' : wmSettings.authMode === 'credentials' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              <span>{quotaNotice ? 'Python SDK · 额度异常' : `Python SDK · ${wmSettings.authMode === 'credentials' ? '专属凭证' : '公共池'}`}</span>
            </button>
          )}
          <button
            type="button"
            onClick={openSettings}
            data-testid="app-settings-btn"
            className="px-3 py-1.5 rounded-xl border border-neutral-200 bg-white hover:bg-neutral-50 text-xs font-medium text-neutral-800 flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <Settings size={14} /> 设置
          </button>
        </div>
      </header>
      )}

      <QuotaNoticeBanner notice={quotaNotice} />

      <main className="flex-1 min-w-0">
        <ErrorBoundary resetKey={location.pathname}>
          <Routes>
            <Route path="/" element={<IndexRedirect />} />
            <Route path="/p/:pageId" element={<BoardPage />} />
            <Route path="/templates" element={<TemplateLibraryPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </ErrorBoundary>
      </main>

      <SettingsModal />
      <NewPageModal open={newPageOpen} onClose={() => setNewPageOpen(false)} />
    </div>
  );
}

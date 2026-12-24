import React from 'react';

interface Props {
  children: React.ReactNode;
  resetKey?: string;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-[60vh] flex items-center justify-center p-6">
          <div className="max-w-lg rounded-2xl bg-white border border-red-200 p-6 shadow-sm">
            <div className="text-sm font-semibold text-red-700 mb-2">当前页面渲染出现异常</div>
            <pre className="text-xs text-neutral-600 whitespace-pre-wrap break-words mb-4 max-h-40 overflow-auto">{this.state.error.message}</pre>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => this.setState({ error: null })}
                className="px-3 py-2 rounded-lg bg-neutral-900 text-white text-xs cursor-pointer"
              >
                重试
              </button>
              <a href="/" className="px-3 py-2 rounded-lg border border-neutral-200 bg-white text-xs text-neutral-700 hover:bg-neutral-50">
                返回看板首页
              </a>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

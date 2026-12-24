import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';

export function MarkdownText({ content }: { content: string }) {
  return (
    <div className="break-words leading-relaxed text-xs text-neutral-800" data-testid="agent-markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          p: ({ children }) => <p className="mb-1.5 last:mb-0 leading-relaxed">{children}</p>,
          strong: ({ children }) => <strong className="font-semibold text-neutral-950">{children}</strong>,
          ul: ({ children }) => <ul className="list-disc pl-4 my-1.5 space-y-1">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal pl-4 my-1.5 space-y-1">{children}</ol>,
          li: ({ children }) => <li className="leading-relaxed pl-0.5">{children}</li>,
          code: ({ children }) => (
            <code className="font-mono text-[11px] bg-white/85 text-neutral-900 px-1 py-0.5 rounded border border-neutral-200/80">
              {children}
            </code>
          ),
          pre: ({ children }) => (
            <pre className="my-2 rounded-lg bg-neutral-900 text-neutral-100 px-3 py-2.5 overflow-x-auto text-[11px] font-mono leading-relaxed [&_code]:bg-transparent [&_code]:text-inherit [&_code]:p-0 [&_code]:border-0">
              {children}
            </pre>
          ),
          h1: ({ children }) => <div className="text-xs font-bold text-neutral-900 mt-2 mb-1 first:mt-0">{children}</div>,
          h2: ({ children }) => <div className="text-xs font-bold text-neutral-900 mt-2 mb-1 first:mt-0">{children}</div>,
          h3: ({ children }) => <div className="text-xs font-semibold text-neutral-900 mt-2 mb-1 first:mt-0">{children}</div>,
          h4: ({ children }) => <div className="text-xs font-semibold text-neutral-900 mt-1.5 mb-1 first:mt-0">{children}</div>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-neutral-300 pl-2.5 text-neutral-600 my-1.5">{children}</blockquote>
          ),
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-700 underline underline-offset-2 hover:text-emerald-800 break-all">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto my-2 rounded-lg border border-neutral-200">
              <table className="w-full text-[11px] border-collapse bg-white">{children}</table>
            </div>
          ),
          th: ({ children }) => <th className="bg-neutral-100 px-2 py-1 text-left font-semibold border-b border-neutral-200">{children}</th>,
          td: ({ children }) => <td className="px-2 py-1 border-b border-neutral-100">{children}</td>,
          hr: () => <hr className="my-2 border-neutral-200" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

import { isValidElement, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { Check, Code2, Copy, Download, Eye, FileCode2, Loader2, Maximize2 } from 'lucide-react';
import { api } from '../api';
import { copyToClipboard } from '../lib/clipboard';
import { buildPreviewSrcDoc, type PreviewArtifact } from './ArtifactPreviewModal';

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function detectPreviewKind(language: string, code: string): 'svg' | 'html' | null {
  const lang = language.toLowerCase();
  const trimmed = code.trim();
  if (lang === 'svg' || (lang === 'xml' && trimmed.startsWith('<svg')) || /^<svg[\s>]/i.test(trimmed)) {
    return 'svg';
  }
  if (lang === 'html' || /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return 'html';
  }
  return null;
}

function RichCodeBlock({
  language,
  rawCode,
  highlightedChildren,
  onOpenModal,
}: {
  language: string;
  rawCode: string;
  highlightedChildren: ReactNode;
  onOpenModal?: (artifact: PreviewArtifact) => void;
}) {
  const previewKind = detectPreviewKind(language, rawCode);
  const [view, setView] = useState<'preview' | 'code'>(previewKind ? 'preview' : 'code');
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    const ok = await copyToClipboard(rawCode);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const download = () => {
    const ext = previewKind || 'txt';
    const mime =
      previewKind === 'svg'
        ? 'image/svg+xml;charset=utf-8'
        : previewKind === 'html'
          ? 'text/html;charset=utf-8'
          : 'text/plain;charset=utf-8';
    const blob = new Blob([rawCode], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `artifact.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="my-3.5 overflow-hidden rounded-xl border border-white/[0.09] bg-[#0b0b0f] shadow-[0_6px_24px_rgba(0,0,0,0.28)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.025] px-3.5 py-1.5">
        <div className="flex items-center gap-2">
          <span className="font-mono-code text-[11px] font-medium text-zinc-400">
            {language || previewKind || 'text'}
          </span>
          {previewKind && (
            <div className="inline-flex rounded-md border border-white/[0.08] bg-black/40 p-0.5">
              <button
                type="button"
                onClick={() => setView('preview')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] cursor-pointer ${
                  view === 'preview' ? 'bg-white/[0.12] text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Eye className="h-3 w-3" /> 预览
              </button>
              <button
                type="button"
                onClick={() => setView('code')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] cursor-pointer ${
                  view === 'code' ? 'bg-white/[0.12] text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Code2 className="h-3 w-3" /> 代码
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {previewKind && onOpenModal && (
            <button
              type="button"
              onClick={() =>
                onOpenModal({
                  title: `preview.${previewKind}`,
                  kind: previewKind,
                  code: rawCode,
                })
              }
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
            >
              <Maximize2 className="h-3 w-3" /> 全屏
            </button>
          )}
          {previewKind && (
            <button
              type="button"
              onClick={download}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
            >
              <Download className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void copy()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      {previewKind && view === 'preview' ? (
        <div className="preview-checkerboard h-[360px] w-full overflow-hidden">
          <iframe
            title={`inline-${previewKind}`}
            sandbox="allow-scripts"
            srcDoc={buildPreviewSrcDoc(previewKind, rawCode, false)}
            className="h-full w-full border-0"
          />
        </div>
      ) : (
        <pre className="font-mono-code overflow-x-auto p-3.5 text-[12.5px] leading-relaxed text-zinc-200">
          <code>{highlightedChildren}</code>
        </pre>
      )}
    </div>
  );
}

function RemotePreviewFileChip({
  nodeId,
  filePath,
  onOpenModal,
}: {
  nodeId: string;
  filePath: string;
  onOpenModal: (artifact: PreviewArtifact) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const kind: 'svg' | 'html' = /\.svg$/i.test(filePath) ? 'svg' : 'html';
  const fileName = filePath.split('/').pop() || filePath;

  const openRemote = async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await api.readRemoteFile(nodeId, filePath);
      onOpenModal({ title: fileName, kind, code: res.content });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="inline-flex flex-col gap-1">
      <button
        type="button"
        onClick={() => void openRemote()}
        disabled={loading}
        className="inline-flex items-center gap-2 rounded-xl border border-sky-400/25 bg-sky-400/10 px-3 py-1.5 text-xs text-sky-200 transition-colors hover:border-sky-400/45 hover:bg-sky-400/18 cursor-pointer"
      >
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileCode2 className="h-3.5 w-3.5" />}
        <span className="font-medium">预览远端 {kind.toUpperCase()}</span>
        <span className="font-mono-code max-w-[240px] truncate text-[11px] text-sky-300/80">{fileName}</span>
      </button>
      {err && <span className="text-[11px] text-red-300">{err}</span>}
    </div>
  );
}

function convertTsvBlocksToGfm(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].includes('\t')) {
      const block: string[] = [];
      while (i < lines.length && lines[i].includes('\t')) {
        block.push(lines[i]);
        i++;
      }
      if (block.length >= 2) {
        const rows = block.map((l) => l.split('\t').map((c) => c.trim()));
        const maxCols = Math.max(...rows.map((r) => r.length));
        if (maxCols >= 2) {
          const normalized = rows.map((r, idx) => {
            if (idx === 0 && r.length === maxCols - 1) return ['', ...r];
            while (r.length < maxCols) r.push('');
            return r;
          });
          const esc = (cell: string) => cell.replace(/\|/g, '\\|');
          const header = `| ${normalized[0].map(esc).join(' | ')} |`;
          const sep = `| ${Array(maxCols).fill('---').join(' | ')} |`;
          const body = normalized.slice(1).map((r) => `| ${r.map(esc).join(' | ')} |`);
          if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('');
          out.push(header, sep, ...body, '');
          continue;
        }
      }
      out.push(...block);
    } else {
      out.push(lines[i]);
      i++;
    }
  }
  return out.join('\n');
}

function normalizeRichMarkdown(md: string): string {
  // Split around fenced code blocks (```...```) and inline code (`...`) so code is untouched
  const parts = md.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      const cleaned = part.replace(/<(?:thinking|think)>[\s\S]*?<\/(?:thinking|think)>/gi, '');
      const withMath = cleaned
        .replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
        .replace(/\\\((.+?)\\\)/g, (_m, expr: string) => `$${expr.trim()}$`);
      return convertTsvBlocksToGfm(withMath);
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function MarkdownView({
  content,
  nodeId,
  onOpenArtifact,
}: {
  content: string;
  nodeId?: string;
  onOpenArtifact?: (artifact: PreviewArtifact) => void;
}) {
  const normalizedContent = useMemo(() => normalizeRichMarkdown(content), [content]);

  // Detect remote .svg / .html file paths mentioned in agent output for 1-click live preview
  const remotePreviewPaths = useMemo(() => {
    if (!nodeId || !onOpenArtifact) return [];
    const matches = Array.from(
      content.matchAll(/(\/[^\s`"'()<>]+?\.(?:svg|html|htm))/gi),
    ).map((m) => m[1]);
    return Array.from(new Set(matches)).slice(0, 6);
  }, [content, nodeId, onOpenArtifact]);

  return (
    <div className="prose-chat">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          [rehypeKatex, { strict: false, throwOnError: false }],
          [rehypeHighlight, { detect: true, ignoreMissing: true }],
        ]}
        components={{
          pre({ children }) {
            // Unwrap pre so RichCodeBlock owns the container
            return <>{children}</>;
          },
          table({ children }) {
            return (
              <div className="my-3.5 overflow-x-auto rounded-xl border border-white/[0.08] bg-white/[0.015]">
                <table>{children}</table>
              </div>
            );
          },
          code({ className, children, ...props }) {
            const match = /language-([\w-]+)/.exec(className || '');
            const rawCode = extractText(children).replace(/\n$/, '');
            const isBlock = Boolean(match) || rawCode.includes('\n');
            if (isBlock) {
              return (
                <RichCodeBlock
                  language={match?.[1] || ''}
                  rawCode={rawCode}
                  highlightedChildren={children}
                  onOpenModal={onOpenArtifact}
                />
              );
            }
            return (
              <code {...props} className="inline-code font-mono-code">
                {children}
              </code>
            );
          },
        }}
      >
        {normalizedContent}
      </ReactMarkdown>

      {remotePreviewPaths.length > 0 && nodeId && onOpenArtifact && (
        <div className="mt-3 flex flex-wrap gap-2">
          {remotePreviewPaths.map((p) => (
            <RemotePreviewFileChip key={p} nodeId={nodeId} filePath={p} onOpenModal={onOpenArtifact} />
          ))}
        </div>
      )}
    </div>
  );
}

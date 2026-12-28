import { isValidElement, memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { common as lowlightCommon } from 'lowlight';
import 'katex/dist/katex.min.css';
import 'highlight.js/styles/github-dark-dimmed.min.css';
import { Check, Code2, Copy, Download, ExternalLink, Eye, FileCode2, ImageOff, Loader2, Maximize2 } from 'lucide-react';
import type { ChatAttachment } from '@agenthub/shared';
import { api } from '../api';
import { copyToClipboard } from '../lib/clipboard';
import { normalizeMath } from '../lib/math-markdown';
import { copyMathSelection, equationClipboard } from '../lib/math-clipboard';
import { useAppStore } from '../store';
import { buildPreviewSrcDoc, type PreviewArtifact } from '../lib/preview-doc';

const REMARK_PLUGINS: any[] = [remarkGfm, [remarkMath, { singleDollarTextMath: false }]];
const REHYPE_PLUGINS_DONE: any[] = [
  [rehypeKatex, { strict: false, throwOnError: false }],
  [rehypeHighlight, { languages: lowlightCommon, detect: true, ignoreMissing: true }],
];
const REHYPE_PLUGINS_STREAM: any[] = [
  [rehypeKatex, { strict: false, throwOnError: false }],
  [rehypeHighlight, { languages: lowlightCommon, detect: false, ignoreMissing: true }],
];

function safeUrlTransform(url: string): string {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  if (
    /^(?:https?:|mailto:|sandbox:|file:|blob:|data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,)/i.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('#') ||
    /^[a-zA-Z]:[\\/]/.test(trimmed)
  ) {
    return trimmed;
  }
  return '';
}

function resolveRemoteUrl(
  rawUrl: string,
  nodeId?: string,
  download = false,
): { url: string; remotePath: string | null; fileName: string; isRemoteFile: boolean } {
  const trimmed = String(rawUrl || '').trim();
  if (/^(?:https?:|mailto:|blob:|data:)/i.test(trimmed) || trimmed.startsWith('/api/')) {
    return { url: trimmed, remotePath: null, fileName: trimmed.split('/').pop() || 'file', isRemoteFile: false };
  }

  let remotePath: string | null = null;
  if (/^sandbox:/i.test(trimmed)) {
    remotePath = trimmed.slice('sandbox:'.length);
  } else if (/^file:\/\//i.test(trimmed)) {
    remotePath = trimmed.slice('file://'.length);
    try {
      remotePath = decodeURIComponent(remotePath);
    } catch {}
  } else if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    remotePath = trimmed;
  } else if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    remotePath = trimmed;
  }

  if (remotePath && nodeId) {
    const fileName = remotePath.split(/[\\/]/).filter(Boolean).pop() || 'file';
    const url = `/api/nodes/${encodeURIComponent(nodeId)}/raw?path=${encodeURIComponent(remotePath)}${
      download ? '&download=1' : ''
    }`;
    return { url, remotePath, fileName, isRemoteFile: true };
  }

  return { url: trimmed, remotePath: null, fileName: trimmed.split('/').pop() || 'file', isRemoteFile: false };
}

function RemoteMarkdownImage({
  src,
  alt,
  nodeId,
  onPreviewImage,
}: {
  src?: string;
  alt?: string;
  nodeId?: string;
  onPreviewImage?: (att: ChatAttachment) => void;
}) {
  const [failed, setFailed] = useState(false);
  if (!src) return null;
  const resolved = resolveRemoteUrl(src, nodeId, false);
  const downloadUrl = resolved.isRemoteFile ? resolveRemoteUrl(src, nodeId, true).url : resolved.url;

  if (failed || !resolved.url) {
    return (
      <span className="my-2 inline-flex items-center gap-2 rounded-xl border border-white/[0.09] bg-white/[0.03] px-3 py-2 text-xs text-zinc-400">
        <ImageOff className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
        <span className="truncate max-w-[320px]">{alt || resolved.fileName}</span>
        {resolved.isRemoteFile && (
          <a
            href={downloadUrl}
            download={resolved.fileName}
            className="inline-flex shrink-0 items-center gap-1 text-sky-400 hover:underline"
          >
            <Download className="h-3 w-3" /> 下载
          </a>
        )}
      </span>
    );
  }

  return (
    <span className="group/mdimg relative my-3 inline-block max-w-full overflow-hidden rounded-xl border border-white/[0.1] bg-black/15">
      <img
        src={resolved.url}
        alt={alt || resolved.fileName}
        loading="lazy"
        onError={() => setFailed(true)}
        onClick={() => {
          if (onPreviewImage) {
            onPreviewImage({
              id: resolved.url,
              name: alt || resolved.fileName,
              mimeType: 'image/png',
              size: 0,
              url: resolved.url,
            });
          } else {
            window.open(resolved.url, '_blank', 'noopener,noreferrer');
          }
        }}
        className="block max-h-[460px] max-w-full cursor-zoom-in object-contain"
      />
      <span className="pointer-events-none absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover/mdimg:opacity-100">
        <a
          href={downloadUrl}
          download={resolved.fileName}
          onClick={(e) => e.stopPropagation()}
          title={`下载 ${resolved.fileName}`}
          className="pointer-events-auto inline-flex h-7 w-7 items-center justify-center rounded-lg bg-black/70 text-zinc-100 backdrop-blur-md transition-colors hover:bg-black"
        >
          <Download className="h-3.5 w-3.5" />
        </a>
      </span>
    </span>
  );
}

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
  streaming,
}: {
  language: string;
  rawCode: string;
  highlightedChildren: ReactNode;
  onOpenModal?: (artifact: PreviewArtifact) => void;
  streaming?: boolean;
}) {
  const previewKind = detectPreviewKind(language, rawCode);
  const [view, setView] = useState<'preview' | 'code'>(previewKind && !streaming ? 'preview' : 'code');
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="my-4 overflow-hidden rounded-2xl bg-[#0b0b0f]">
      <div data-copy-ignore className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.025] px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="font-mono-code text-[11px] font-medium text-zinc-400">
            {language || previewKind || 'text'}
          </span>
          {previewKind && (
            <div className="inline-flex rounded-md border border-white/[0.08] bg-black/40 p-0.5">
              <button
                type="button"
                onClick={() => setView('preview')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] cursor-pointer transition-colors ${
                  view === 'preview' ? 'ovis-active-chip' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Eye className="h-3 w-3" /> 预览
              </button>
              <button
                type="button"
                onClick={() => setView('code')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] cursor-pointer transition-colors ${
                  view === 'code' ? 'ovis-active-chip' : 'text-zinc-500 hover:text-zinc-300'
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

function isLikelyTsvTable(block: string[]): boolean {
  if (block.length < 2) return false;
  // Never convert indented code / Makefiles / logs starting with tab or spaces
  if (block.some((l) => /^[\t ]/.test(l) || !l.includes('\t'))) return false;
  const rows = block.map((l) => l.split('\t').map((c) => c.trim()));
  const colCounts = rows.map((r) => r.length);
  const maxCols = Math.max(...colCounts);
  const minCols = Math.min(...colCounts);
  if (maxCols < 2 || maxCols - minCols > 1) return false;
  // Reject inconsistent ragged rows in body
  const bodyCounts = colCounts.slice(1);
  if (new Set(bodyCounts).size > 1 || bodyCounts[0] !== maxCols) return false;
  // Require at least 2 non-empty cells in header or first body row
  const headerNonEmpty = rows[0].filter(Boolean).length;
  if (headerNonEmpty < 2 && rows[0].length !== maxCols - 1) return false;
  return true;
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
      if (isLikelyTsvTable(block)) {
        const rows = block.map((l) => l.split('\t').map((c) => c.trim()));
        const maxCols = Math.max(...rows.map((r) => r.length));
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
      out.push(...block);
    } else {
      out.push(lines[i]);
      i++;
    }
  }
  return out.join('\n');
}

function transformProseChunk(prose: string): string {
  const inlineParts = prose.split(/(`+[^`\n]+`+)/g);
  return inlineParts
    .map((seg, i) => {
      if (i % 2 === 1) return seg;
      const cleaned = seg.replace(/<(?:thinking|think)>[\s\S]*?<\/(?:thinking|think)>/gi, '');
      return convertTsvBlocksToGfm(normalizeMath(cleaned));
    })
    .join('');
}

function normalizeRichMarkdown(md: string): string {
  // Proper line-by-line fence parser supporting 3+ backticks/tildes & unclosed streaming fences
  const lines = md.split('\n');
  const out: string[] = [];
  let proseBuf: string[] = [];
  let activeFenceChar = '';
  let activeFenceLen = 0;

  const flushProse = () => {
    if (proseBuf.length === 0) return;
    out.push(transformProseChunk(proseBuf.join('\n')));
    proseBuf = [];
  };

  for (const line of lines) {
    if (!activeFenceChar) {
      const openM = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (openM) {
        flushProse();
        activeFenceChar = openM[1][0];
        activeFenceLen = openM[1].length;
        out.push(line);
      } else {
        proseBuf.push(line);
      }
    } else {
      out.push(line);
      const closeRe = new RegExp(`^ {0,3}${activeFenceChar}{${activeFenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        activeFenceChar = '';
        activeFenceLen = 0;
      }
    }
  }
  flushProse();

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function copyEquation(element: HTMLElement) {
  const data = equationClipboard(element);
  const ok = data && await copyToClipboard(data.text, data.html);
  useAppStore.getState().showToast(ok ? '已复制公式' : '复制失败，请选中公式复制');
}

// Keep the component type stable across streaming updates. Each equation has
// many nested spans which would otherwise be remounted for every token.
const MarkdownSpan: Components['span'] = ({ node, ...props }) => {
  if (props.className === 'katex-html' && Array.isArray(props.children)) {
    const tag = props.children.at(-1);
    if (isValidElement<{ className?: string }>(tag) && tag.props.className === 'tag') {
      return (
        <span {...props} className="katex-html numbered-equation">
          <span className="equation-body">{props.children.slice(0, -1)}</span>
          {tag}
        </span>
      );
    }
  }
  if (props.className !== 'katex') return <span {...props} />;
  return (
    <span {...props} role="button" tabIndex={0} title="复制公式到 Word"
      onClick={event => {
        if (event.currentTarget.closest('a') || !window.getSelection()?.isCollapsed) return;
        void copyEquation(event.currentTarget);
      }}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (!event.repeat) void copyEquation(event.currentTarget);
      }}
    />
  );
};

export const MarkdownView = memo(function MarkdownView({
  content,
  localStudy,
  nodeId,
  streaming,
  onOpenArtifact,
  onPreviewImage,
}: {
  content: string;
  localStudy?: boolean;
  nodeId?: string;
  streaming?: boolean;
  onOpenArtifact?: (artifact: PreviewArtifact) => void;
  onPreviewImage?: (att: ChatAttachment) => void;
}) {
  const normalizedContent = useMemo(() => normalizeRichMarkdown(content), [content]);

  // Detect standalone remote .svg / .html file paths mentioned in agent output (excluding http/https URLs)
  const remotePreviewPaths = useMemo(() => {
    if (!nodeId || !onOpenArtifact) return [];
    const matches = Array.from(
      content.matchAll(/(?:^|[\s`"'(\[])((?:\/(?!\/)[^\s`"'()<>]+?|[a-zA-Z]:[\\/][^\s`"'()<>]+?)\.(?:svg|html|htm))(?=$|[\s`"'),\]])/gim),
    ).map((m) => m[1]);
    return Array.from(new Set(matches)).slice(0, 6);
  }, [content, nodeId, onOpenArtifact]);

  return (
    <div className="prose-chat" onCopy={copyMathSelection}>
      <ReactMarkdown
        urlTransform={safeUrlTransform}
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={streaming ? REHYPE_PLUGINS_STREAM : REHYPE_PLUGINS_DONE}
        components={{
          span: MarkdownSpan,
          pre({ children }) {
            // Unwrap pre so RichCodeBlock owns the container
            return <>{children}</>;
          },
          img({ src, alt }) {
            if (localStudy) return <span>{alt}</span>;
            return (
              <RemoteMarkdownImage
                src={src}
                alt={alt}
                nodeId={nodeId}
                onPreviewImage={onPreviewImage}
              />
            );
          },
          a({ href, children }) {
            if (!href || localStudy) return <span>{children}</span>;
            const resolved = resolveRemoteUrl(href, nodeId, true);
            if (resolved.isRemoteFile) {
              return (
                <a
                  href={resolved.url}
                  download={resolved.fileName}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-400/10 px-2.5 py-0.5 text-[12.5px] font-medium text-sky-300 no-underline transition-colors hover:border-sky-400/50 hover:bg-sky-400/18"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span>{children}</span>
                </a>
              );
            }
            return (
              <a
                href={resolved.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5"
              >
                <span>{children}</span>
                <ExternalLink className="h-3 w-3 shrink-0 opacity-65" />
              </a>
            );
          },
          table({ children }) {
            return (
              <div className="ovis-tonal-card my-4 overflow-x-auto rounded-2xl">
                <table>{children}</table>
              </div>
            );
          },
          code({ node, className, children, ...props }) {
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
                  streaming={streaming}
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
        <div data-copy-ignore className="mt-3 flex flex-wrap gap-2">
          {remotePreviewPaths.map((p) => (
            <RemotePreviewFileChip key={p} nodeId={nodeId} filePath={p} onOpenModal={onOpenArtifact} />
          ))}
        </div>
      )}
    </div>
  );
});

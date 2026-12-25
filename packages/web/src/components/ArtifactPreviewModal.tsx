import { useEffect, useState } from 'react';
import { Check, Code2, Copy, Download, Eye, Moon, Sun } from 'lucide-react';
import { copyToClipboard } from '../lib/clipboard';
import { useAppStore } from '../store';
import { Button, Modal } from './ui/primitives';

import { buildPreviewSrcDoc, type PreviewArtifact } from '../lib/preview-doc';
export { buildPreviewSrcDoc, type PreviewArtifact };

export function ArtifactPreviewModal({
  artifact,
  onClose,
}: {
  artifact: PreviewArtifact | null;
  onClose: () => void;
}) {
  const theme = useAppStore((s) => s.theme);
  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  const [lightBg, setLightBg] = useState(theme === 'light');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setLightBg(theme === 'light');
  }, [theme, artifact]);

  const handleCopy = async () => {
    if (!artifact) return;
    const ok = await copyToClipboard(artifact.code);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const handleDownload = () => {
    if (!artifact) return;
    const ext = artifact.kind === 'svg' ? 'svg' : 'html';
    const mime = artifact.kind === 'svg' ? 'image/svg+xml;charset=utf-8' : 'text/html;charset=utf-8';
    const blob = new Blob([artifact.code], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.title.endsWith(`.${ext}`) ? artifact.title : `${artifact.title}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <Modal
      open={Boolean(artifact)}
      onClose={onClose}
      title={artifact?.title || ''}
      maxWidth="max-w-5xl"
    >
      {artifact && (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-black/40 p-0.5">
            <button
              type="button"
              onClick={() => setMode('preview')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium cursor-pointer transition-colors ${
                mode === 'preview' ? 'ovis-active-chip' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Eye className="h-3.5 w-3.5" /> 实时预览
            </button>
            <button
              type="button"
              onClick={() => setMode('code')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium cursor-pointer transition-colors ${
                mode === 'code' ? 'ovis-active-chip' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Code2 className="h-3.5 w-3.5" /> 源码
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {artifact.kind === 'svg' && mode === 'preview' && (
              <Button size="sm" variant="secondary" onClick={() => setLightBg((v) => !v)}>
                {lightBg ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
                {lightBg ? '暗色底' : '亮色底'}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => void handleCopy()}>
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? '已复制' : '复制源码'}
            </Button>
            <Button size="sm" variant="primary" onClick={handleDownload}>
              <Download className="h-3.5 w-3.5" /> 下载文件
            </Button>
          </div>
        </div>

        {mode === 'preview' ? (
          <div className="preview-checkerboard h-[66vh] w-full overflow-hidden rounded-xl border border-white/[0.09]">
            <iframe
              title={artifact.title}
              sandbox="allow-scripts"
              srcDoc={buildPreviewSrcDoc(artifact.kind, artifact.code, lightBg)}
              className="h-full w-full border-0"
            />
          </div>
        ) : (
          <pre className="font-mono-code max-h-[66vh] overflow-auto rounded-xl border border-white/[0.09] bg-[#0b0b0f] p-4 text-xs leading-relaxed text-zinc-200 select-text">
            <code>{artifact.code}</code>
          </pre>
        )}
      </div>
      )}
    </Modal>
  );
}

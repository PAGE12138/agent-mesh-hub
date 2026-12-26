import { usePopoverBounds } from '../lib/use-popover-bounds';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Loader2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { AgentType } from '@agenthub/shared';
import { useAppStore } from '../store';
import { Button, Input, useEscapeKey } from './ui/primitives';

export function ModelPickerPopover({
  nodeId,
  agent,
  selectedModel,
  onSelect,
  placement = 'bottom',
  compact = false,
}: {
  nodeId: string;
  agent: AgentType;
  selectedModel: string;
  onSelect: (model: string) => void;
  placement?: 'top' | 'bottom';
  compact?: boolean;
}) {
  const { loadNodeModels } = useAppStore.getState();
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [customModel, setCustomModel] = useState('');
  const ref = useRef<HTMLDivElement | null>(null);
  const panel = usePopoverBounds(open, placement);
  useEscapeKey(open, () => setOpen(false));

  const entry = useAppStore(s => s.modelsCache[`${nodeId}:${agent}`]);
  const models = entry?.models || [];
  const loading = Boolean(entry?.loading);
  const isLive = Boolean(entry?.live);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    setFilterText('');
  }, [nodeId, agent]);

  // Only fetches if not yet cached; subsequent opens use cache instantaneously!
  useEffect(() => {
    if (open && nodeId) {
      void loadNodeModels(nodeId, agent, false);
    }
  }, [open, nodeId, agent, loadNodeModels]);

  const filteredModels = filterText.trim()
    ? models.filter(
        (m) =>
          m.label.toLowerCase().includes(filterText.trim().toLowerCase()) ||
          m.id.toLowerCase().includes(filterText.trim().toLowerCase()),
      )
    : models;

  const rawLabel =
    models.find((m) => m.id === selectedModel)?.label ||
    (selectedModel.includes('::') ? selectedModel.split('::').slice(1).join('::') : selectedModel) ||
    '默认模型';
  // Strip verbose parenthetical hints in trigger pill so model name never truncates awkwardly
  const currentLabel = rawLabel.replace(/\s*\((?:当前默认|当前配置|Sonnet 默认|Opus 默认|Haiku 默认)\)$/, '');
  const opensUp = placement === 'top';

  const applyCustom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customModel.trim()) return;
    onSelect(customModel.trim());
    setCustomModel('');
    setOpen(false);
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={`当前模型：${rawLabel}`}
        className={
          compact
            ? 'ovis-ghost-pill inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer'
            : 'ovis-pill-surface inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl px-2.5 text-xs text-zinc-300 cursor-pointer'
        }
      >
        <SlidersHorizontal className="h-3 w-3 shrink-0 text-zinc-400" />
        {!compact && <span className="max-w-[160px] truncate">{currentLabel}</span>}
        <ChevronDown className={`h-3 w-3 shrink-0 text-zinc-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={panel}
            initial={{ opacity: 0, y: opensUp ? 4 : -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: opensUp ? 3 : -3, scale: 0.98 }}
            transition={{ duration: 0.12, ease: [0.2, 0.9, 0.2, 1] }}
            style={{ transformOrigin: opensUp ? 'bottom right' : 'top left' }}
            className={`ovis-pop-panel absolute z-50 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-2xl p-2 ${
              opensUp ? 'bottom-full mb-2' : 'left-0 top-full mt-2'
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between px-2 py-1">
              <span className="text-[11px] font-medium text-zinc-400">
                选择模型 {isLive ? `(已缓存 ${models.length})` : `(预设 ${models.length})`}
              </span>
              <button
                type="button"
                onClick={() => void loadNodeModels(nodeId, agent, true)}
                disabled={loading}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
              >
                {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                <span>刷新</span>
              </button>
            </div>

            {models.length > 6 && (
              <div className="mb-1.5 px-1">
                <Input
                  className="h-7 text-xs"
                  placeholder="搜索过滤模型..."
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                />
              </div>
            )}

            <div className="max-h-64 space-y-0.5 overflow-y-auto pr-0.5">
              <button
                type="button"
                onClick={() => {
                  onSelect('');
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                  selectedModel === ''
                    ? 'bg-sky-400/15 text-sky-200'
                    : 'text-zinc-300 hover:bg-white/[0.05]'
                }`}
              >
                <span>跟随远端默认模型</span>
                {selectedModel === '' && <Check className="h-3.5 w-3.5 text-sky-400" />}
              </button>

              {loading && models.length === 0 && (
                <div className="flex items-center gap-2 px-2.5 py-3 text-xs text-zinc-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                  <span>读取中...</span>
                </div>
              )}

              {filteredModels.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    onSelect(m.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                    selectedModel === m.id
                      ? 'bg-sky-400/15 text-sky-200'
                      : 'text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{m.label}</div>
                    {m.label !== m.id && (
                      <div className="font-mono-code truncate text-[11px] text-zinc-500">{m.id}</div>
                    )}
                  </div>
                  {selectedModel === m.id && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                </button>
              ))}
            </div>

            <form onSubmit={applyCustom} className="mt-2 flex items-center gap-2 border-t border-white/[0.07] pt-2">
              <Input
                className="font-mono-code h-8 min-w-0 flex-1 text-xs"
                placeholder="输入任意自定义模型 ID..."
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                variant="primary"
                disabled={!customModel.trim()}
                className="h-8 shrink-0 whitespace-nowrap px-3"
              >
                应用
              </Button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

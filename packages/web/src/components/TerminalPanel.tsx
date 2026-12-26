import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import {
  ChevronDown,
  ClipboardPaste,
  Eraser,
  FolderSync,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  RotateCw,
  Server,
  TerminalSquare,
  X,
} from 'lucide-react';
import type { NodeRecord, TerminalSessionSummary } from '@agenthub/shared';
import { api } from '../api';
import { useAppStore } from '../store';
import { copyToClipboard } from '../lib/clipboard';

const HEIGHT_STORAGE_KEY = 'ovis_terminal_height';
const DEFAULT_HEIGHT = 300;
const MIN_HEIGHT = 180;

const DARK_XTERM_THEME: ITheme = {
  background: '#0b0b0f',
  foreground: '#e4e4e7',
  cursor: '#38bdf8',
  cursorAccent: '#09090b',
  selectionBackground: 'rgba(56, 189, 248, 0.28)',
  black: '#18181b',
  red: '#f87171',
  green: '#34d399',
  yellow: '#fbbf24',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e4e4e7',
  brightBlack: '#71717a',
  brightRed: '#fca5a5',
  brightGreen: '#6ee7b7',
  brightYellow: '#fcd34d',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#fafafa',
};

const LIGHT_XTERM_THEME: ITheme = {
  background: '#fafafa',
  foreground: '#18181b',
  cursor: '#2563eb',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(37, 99, 235, 0.18)',
  black: '#18181b',
  red: '#dc2626',
  green: '#059669',
  yellow: '#d97706',
  blue: '#2563eb',
  magenta: '#7c3aed',
  cyan: '#0891b2',
  white: '#52525b',
  brightBlack: '#71717a',
  brightRed: '#ef4444',
  brightGreen: '#10b981',
  brightYellow: '#f59e0b',
  brightBlue: '#3b82f6',
  brightMagenta: '#8b5cf6',
  brightCyan: '#06b6d4',
  brightWhite: '#18181b',
};

const QUICK_KEYS: { label: string; seq: string; title?: string }[] = [
  { label: 'Esc', seq: '\x1b' },
  { label: 'Tab', seq: '\t' },
  { label: 'Ctrl+C', seq: '\x03', title: '中断当前命令' },
  { label: 'Ctrl+D', seq: '\x04', title: 'EOF / 退出' },
  { label: 'Ctrl+L', seq: '\x0c', title: '清屏' },
  { label: '↑', seq: '\x1b[A' },
  { label: '↓', seq: '\x1b[B' },
  { label: '←', seq: '\x1b[D' },
  { label: '→', seq: '\x1b[C' },
];

function readSavedHeight(): number {
  try {
    const v = Number(localStorage.getItem(HEIGHT_STORAGE_KEY));
    if (Number.isFinite(v) && v >= MIN_HEIGHT && v <= 900) return v;
  } catch {}
  return DEFAULT_HEIGHT;
}

function buildTerminalWsUrl(termId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/terminals/${encodeURIComponent(termId)}`;
}

export function TerminalPanel({
  open,
  nodes,
  defaultNodeId,
  defaultCwd,
  onClose,
  onCountChange,
}: {
  open: boolean;
  nodes: NodeRecord[];
  defaultNodeId: string;
  defaultCwd: string;
  onClose: () => void;
  onCountChange?: (runningCount: number) => void;
}) {
  const theme = useAppStore(s => s.theme);
  const { showToast } = useAppStore.getState();
  const [sessions, setSessions] = useState<TerminalSessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [height, setHeight] = useState<number>(readSavedHeight);
  const [maximized, setMaximized] = useState(false);
  const [showKeyBar, setShowKeyBar] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const [nodeMenuPos, setNodeMenuPos] = useState<{ x: number; y: number } | null>(null);

  const nodeMenuRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const autoBootedRef = useRef(false);
  const dragStartRef = useRef<{ y: number; startH: number } | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeId) || null,
    [sessions, activeId],
  );

  useEffect(() => {
    const running = sessions.filter((s) => s.status === 'running' || s.status === 'connecting').length;
    onCountChange?.(running);
  }, [sessions, onCountChange]);

  // Close server dropdown on outside click
  useEffect(() => {
    if (!nodeMenuPos) return;
    const onDown = (e: MouseEvent) => {
      if (nodeMenuRef.current && !nodeMenuRef.current.contains(e.target as Node)) {
        setNodeMenuPos(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [nodeMenuPos]);

  const spawnTerminal = useCallback(
    async (targetNodeId?: string, targetCwd?: string) => {
      const nid =
        targetNodeId ||
        defaultNodeId ||
        nodes.find((n) => n.status === 'online')?.id ||
        nodes[0]?.id;
      if (!nid) {
        showToast('请先连接至少一台设备');
        return;
      }
      setCreating(true);
      setNodeMenuPos(null);
      try {
        const cols = termRef.current?.cols || 100;
        const rows = termRef.current?.rows || 24;
        const cwd = targetNodeId && targetNodeId !== defaultNodeId ? '~' : targetCwd || defaultCwd || '~';
        const { terminal } = await api.createTerminal({ nodeId: nid, cwd, cols, rows });
        setSessions((prev) => [...prev.filter((x) => x.id !== terminal.id), terminal]);
        setActiveId(terminal.id);
      } catch (err) {
        showToast(`打开终端失败: ${(err as Error).message}`);
      } finally {
        setCreating(false);
      }
    },
    [defaultNodeId, defaultCwd, nodes, showToast],
  );

  // Fetch existing live sessions on open; auto-spawn one if none exist
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api
      .listTerminals()
      .then(({ terminals }) => {
        if (cancelled) return;
        setSessions(terminals);
        if (terminals.length > 0) {
          setActiveId((cur) => (terminals.some((t) => t.id === cur) ? cur : terminals[terminals.length - 1].id));
          autoBootedRef.current = true;
        } else if (!autoBootedRef.current && nodes.length > 0) {
          autoBootedRef.current = true;
          void spawnTerminal();
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, nodes.length, spawnTerminal]);

  // Update xterm theme dynamically when switching Dark <-> Light
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = theme === 'light' ? LIGHT_XTERM_THEME : DARK_XTERM_THEME;
    }
  }, [theme]);

  // Mount xterm.js + attach WebSocket for the active session
  useEffect(() => {
    if (!open || !activeId || !hostRef.current) return;

    const container = hostRef.current;
    container.innerHTML = '';

    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorWidth: 2,
      fontFamily: '"JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.38,
      scrollback: 5000,
      convertEol: false,
      theme: theme === 'light' ? LIGHT_XTERM_THEME : DARK_XTERM_THEME,
    });
    const fitAddon = new FitAddon();
    const linksAddon = new WebLinksAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(linksAddon);
    term.open(container);
    termRef.current = term;
    fitRef.current = fitAddon;

    // Support Ctrl+Shift+C / Ctrl+Shift+V copy & paste cleanly
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === 'keydown' && (ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'c') {
        const sel = term.getSelection();
        if (sel) {
          void copyToClipboard(sel);
          showToast('已复制选中内容');
          return false;
        }
      }
      if (ev.type === 'keydown' && (ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'v') {
        if (navigator.clipboard?.readText) {
          void navigator.clipboard.readText().then((txt) => {
            if (txt && wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'input', data: txt }));
            }
          });
          return false;
        }
      }
      return true;
    });

    const sendResize = () => {
      try {
        fitAddon.fit();
      } catch {}
      if (wsRef.current?.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        wsRef.current.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };

    const ws = new WebSocket(buildTerminalWsUrl(activeId));
    wsRef.current = ws;

    ws.onopen = () => {
      requestAnimationFrame(() => {
        sendResize();
        term.focus();
      });
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          data?: string;
          session?: TerminalSessionSummary;
          code?: number | null;
        };
        if (msg.type === 'replay' && typeof msg.data === 'string') {
          term.write(msg.data);
        } else if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
        } else if ((msg.type === 'status' || msg.type === 'exit') && msg.session) {
          const next = msg.session;
          setSessions((prev) => prev.map((s) => (s.id === next.id ? next : s)));
          if (msg.type === 'exit') {
            term.write(`\r\n\x1b[90m[会话已退出${typeof msg.code === 'number' ? ` (code ${msg.code})` : ''}，点击右上角重连可恢复]\x1b[0m\r\n`);
          }
        }
      } catch {}
    };

    ws.onerror = () => {
      term.write('\r\n\x1b[31m[WebSocket 连接中断]\x1b[0m\r\n');
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    let resizeRaf: number | null = null;
    const ro = new ResizeObserver(() => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        sendResize();
      });
    });
    ro.observe(container);

    const fitTimer = setTimeout(sendResize, 60);

    return () => {
      clearTimeout(fitTimer);
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      ro.disconnect();
      dataSub.dispose();
      try {
        ws.close();
      } catch {}
      if (wsRef.current === ws) wsRef.current = null;
      try {
        term.dispose();
      } catch {}
      if (termRef.current === term) termRef.current = null;
      if (fitRef.current === fitAddon) fitRef.current = null;
    };
  }, [open, activeId]);

  // Refit whenever maximized or keybar toggles
  useEffect(() => {
    if (!open || !fitRef.current || !termRef.current) return;
    const t = setTimeout(() => {
      try {
        fitRef.current?.fit();
        if (wsRef.current?.readyState === WebSocket.OPEN && termRef.current) {
          wsRef.current.send(
            JSON.stringify({ type: 'resize', cols: termRef.current.cols, rows: termRef.current.rows }),
          );
        }
      } catch {}
    }, 50);
    return () => clearTimeout(t);
  }, [open, maximized, showKeyBar, height]);

  // Drag handle vertical resize
  const handleDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    setMaximized(false);
    dragStartRef.current = { y: e.clientY, startH: height };
    const onMove = (ev: MouseEvent) => {
      if (!dragStartRef.current) return;
      const delta = dragStartRef.current.y - ev.clientY;
      const maxH = Math.max(320, Math.floor(window.innerHeight * 0.78));
      const next = Math.max(MIN_HEIGHT, Math.min(maxH, dragStartRef.current.startH + delta));
      setHeight(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (dragStartRef.current) {
        try {
          localStorage.setItem(HEIGHT_STORAGE_KEY, String(height));
        } catch {}
      }
      dragStartRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  useEffect(() => {
    try {
      localStorage.setItem(HEIGHT_STORAGE_KEY, String(height));
    } catch {}
  }, [height]);

  const handleCloseTab = async (id: string) => {
    try {
      await api.closeTerminal(id);
    } catch {}
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeId === id) {
        setActiveId(next[next.length - 1]?.id || '');
      }
      if (next.length === 0) {
        autoBootedRef.current = false;
      }
      return next;
    });
  };

  const handleReconnect = async () => {
    if (!activeId) return;
    setReconnecting(true);
    try {
      termRef.current?.clear();
      const { terminal } = await api.reconnectTerminal(activeId, {
        cols: termRef.current?.cols,
        rows: termRef.current?.rows,
      });
      setSessions((prev) => prev.map((s) => (s.id === terminal.id ? terminal : s)));
      termRef.current?.focus();
    } catch (err) {
      showToast(`重连失败: ${(err as Error).message}`);
    } finally {
      setReconnecting(false);
    }
  };

  const handleSyncCwd = async () => {
    const targetCwd = (defaultCwd || '~').trim() || '~';
    if (!defaultNodeId) {
      showToast('当前对话尚未选择设备');
      return;
    }
    if (!activeSession || activeSession.nodeId !== defaultNodeId) {
      await spawnTerminal(defaultNodeId, targetCwd);
      return;
    }
    try {
      const { terminal } = await api.cdTerminal(activeSession.id, targetCwd);
      setSessions((prev) => prev.map((s) => (s.id === terminal.id ? terminal : s)));
      termRef.current?.focus();
      showToast(`已切换目录：${targetCwd}`);
    } catch (err) {
      showToast(`同步目录失败: ${(err as Error).message}`);
    }
  };

  const sendQuickSeq = (seq: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: seq }));
      termRef.current?.focus();
    }
  };

  const handleQuickPaste = async () => {
    if (!navigator.clipboard?.readText) {
      showToast('当前环境请使用快捷键粘贴');
      return;
    }
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) sendQuickSeq(txt);
    } catch {
      showToast('无法读取剪贴板，请直接粘贴');
    }
  };

  if (!open) return null;

  return (
    <div
      style={{ height: maximized ? '72vh' : `${height}px` }}
      className="ovis-terminal-shell relative z-20 flex shrink-0 flex-col border-t border-white/[0.08]"
    >
      {/* Top Resize Drag Handle */}
      <div
        role="separator"
        aria-orientation="horizontal"
        title="上下拖动调整终端高度"
        onMouseDown={handleDragStart}
        className="group/resize absolute -top-1.5 left-0 right-0 z-30 flex h-3 cursor-ns-resize items-center justify-center"
      >
        <div className="h-[2px] w-12 rounded-full bg-zinc-500 transition-all group-hover/resize:w-20 group-hover/resize:bg-sky-400/70" />
      </div>

      {/* Multi-Tab Header Bar */}
      <div className="ovis-terminal-bar flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] px-2.5 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          {sessions.map((s) => {
            const isAct = s.id === activeId;
            const dotClass =
              s.status === 'running'
                ? 'bg-emerald-400'
                : s.status === 'connecting'
                  ? 'bg-sky-400 animate-pulse'
                  : s.status === 'error'
                    ? 'bg-red-400'
                    : 'bg-zinc-500';
            return (
              <div
                key={s.id}
                role="tab"
                aria-selected={isAct}
                onClick={() => setActiveId(s.id)}
                title={`${s.nodeName} · ${s.cwd}`}
                className={`group/tab inline-flex h-7 max-w-[210px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs transition-colors ${
                  isAct
                    ? 'ovis-active-row font-medium text-zinc-100'
                    : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                }`}
              >
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                <span className="truncate">{s.nodeName}</span>
                {s.title && s.title !== '~' && (
                  <span className="truncate text-[11px] text-zinc-500">· {s.title}</span>
                )}
                <button
                  type="button"
                  aria-label="关闭终端标签"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCloseTab(s.id);
                  }}
                  className="ml-0.5 rounded p-0.5 text-zinc-500 opacity-70 transition-colors hover:bg-white/[0.1] hover:text-red-400 hover:opacity-100 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          {/* New Terminal in Current Server + Cross-Server Picker */}
          <div className="flex shrink-0 items-center gap-0.5 pl-1">
            <button
              type="button"
              disabled={creating}
              onClick={() => void spawnTerminal()}
              title="在当前设备与目录新建终端"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" /> : <Plus className="h-3.5 w-3.5" />}
            </button>

            {nodes.length > 1 && (
              <div ref={nodeMenuRef} className="relative">
                <button
                  type="button"
                  aria-label="选择设备新建终端"
                  title="选择其他设备新建终端"
                  onClick={(e) => {
                    if (nodeMenuPos) {
                      setNodeMenuPos(null);
                      return;
                    }
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = Math.max(8, Math.min(rect.left, window.innerWidth - 220));
                    const y = Math.max(8, rect.top - 8);
                    setNodeMenuPos({ x, y });
                  }}
                  className="flex h-7 w-6 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                {nodeMenuPos && (
                  <div
                    className="ovis-pop-panel fixed z-50 w-52 -translate-y-full rounded-xl p-1.5"
                    style={{ left: nodeMenuPos.x, top: nodeMenuPos.y }}
                  >
                    <div className="px-2 py-1 text-[10.5px] font-medium text-zinc-500">选择设备打开终端</div>
                    <div className="max-h-52 space-y-0.5 overflow-y-auto">
                      {nodes.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => void spawnTerminal(n.id)}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-zinc-200 transition-colors hover:bg-white/[0.07] cursor-pointer"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Server className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                            <span className="truncate">{n.name}</span>
                          </span>
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              n.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-600'
                            }`}
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Action Strip */}
        <div className="flex shrink-0 items-center gap-0.5">
          {defaultNodeId && (
            <button
              type="button"
              onClick={() => void handleSyncCwd()}
              title={
                activeSession && activeSession.nodeId === defaultNodeId
                  ? `同步到当前对话目录 (${defaultCwd || '~'})`
                  : `在当前对话设备与目录新建终端 (${defaultCwd || '~'})`
              }
              className="inline-flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 text-[11.5px] text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
            >
              <FolderSync className="h-3.5 w-3.5 text-sky-400" />
              <span className="hidden sm:inline">同步目录</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowKeyBar((v) => !v)}
            title="快捷按键栏"
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              showKeyBar
                ? 'bg-sky-400/15 text-sky-400'
                : 'text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100'
            }`}
          >
            <Keyboard className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!activeSession}
            onClick={() => termRef.current?.clear()}
            title="清空屏幕"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 disabled:opacity-35 cursor-pointer"
          >
            <Eraser className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!activeSession || activeSession.status === 'connecting' || reconnecting}
            onClick={() => void handleReconnect()}
            title="重连当前终端"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 disabled:opacity-35 cursor-pointer"
          >
            <RotateCw className={`h-3.5 w-3.5 ${reconnecting ? 'animate-spin text-sky-400' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setMaximized((v) => !v)}
            title={maximized ? '还原高度' : '放大终端'}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
          >
            {maximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="收起终端（后台保持运行）"
            className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100 cursor-pointer"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Optional PenguinHarness-style Quick Key Bar */}
      {showKeyBar && (
        <div className="ovis-terminal-bar flex shrink-0 items-center gap-1 overflow-x-auto border-b border-white/[0.06] px-2.5 py-1 select-none">
          {QUICK_KEYS.map((k) => (
            <button
              key={k.label}
              type="button"
              title={k.title}
              onClick={() => sendQuickSeq(k.seq)}
              className="ovis-pill-surface font-mono-code h-6 shrink-0 whitespace-nowrap rounded-md px-2 text-[11px] text-zinc-300 hover:text-zinc-100 cursor-pointer"
            >
              {k.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void handleQuickPaste()}
            className="ovis-pill-surface inline-flex h-6 shrink-0 whitespace-nowrap items-center gap-1 rounded-md px-2 text-[11px] text-zinc-300 hover:text-zinc-100 cursor-pointer"
          >
            <ClipboardPaste className="h-3 w-3" />
            <span>粘贴</span>
          </button>
        </div>
      )}

      {/* xterm.js Canvas */}
      <div className="relative min-h-0 flex-1 overflow-hidden px-2.5 py-1.5">
        {sessions.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-zinc-500">
            <TerminalSquare className="h-5 w-5 text-zinc-500" />
            <button
              type="button"
              disabled={creating}
              onClick={() => void spawnTerminal()}
              className="ovis-pill-surface inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium text-zinc-200 hover:text-white cursor-pointer"
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" /> : <Plus className="h-3.5 w-3.5" />}
              <span>新建终端</span>
            </button>
          </div>
        ) : (
          <div ref={hostRef} className="h-full w-full" />
        )}
      </div>
    </div>
  );
}

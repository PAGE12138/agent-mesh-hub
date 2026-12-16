import { useEffect, useState } from 'react';
import { Check, ChevronDown, Copy, KeyRound, Loader2, PlugZap } from 'lucide-react';
import { api } from '../api';
import { copyToClipboard } from '../lib/clipboard';
import { useAppStore } from '../store';
import { Button, Input, Modal } from './ui/primitives';

type OsKind = 'linux' | 'macos' | 'windows';

interface PubkeyCommands {
  linux: string;
  macos: string;
  windows: string;
  windowsAdmin: string;
}

export function QuickConnectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { refreshAll, showToast } = useAppStore();
  const [target, setTarget] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showPubkey, setShowPubkey] = useState(false);
  const [osTab, setOsTab] = useState<OsKind>('linux');
  const [winAdmin, setWinAdmin] = useState(false);
  const [commands, setCommands] = useState<PubkeyCommands | null>(null);
  const [copied, setCopied] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .getHubPubkey()
      .then((res) => {
        if (res.commands) {
          setCommands(res.commands);
        } else if (res.pubKey) {
          const psPub = res.pubKey.replace(/'/g, "''");
          setCommands({
            linux: res.oneLiner,
            macos: res.oneLiner,
            windows: `$k='${psPub}'; $d="$env:USERPROFILE\\.ssh"; New-Item -ItemType Directory -Force -Path $d | Out-Null; Add-Content -Encoding utf8 -Path "$d\\authorized_keys" -Value $k`,
            windowsAdmin: `$k='${psPub}'; $f="$env:ProgramData\\ssh\\administrators_authorized_keys"; Add-Content -Encoding utf8 -Path $f -Value $k; icacls $f /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F"`,
          });
        }
      })
      .catch(() => {});
  }, [open]);

  const activeCmd = commands
    ? osTab === 'windows'
      ? winAdmin
        ? commands.windowsAdmin
        : commands.windows
      : commands[osTab]
    : '';

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target.trim()) return;
    setConnecting(true);
    setError(null);
    try {
      const res = await api.quickConnectNode({
        target: target.trim(),
        password: password || undefined,
        name: name.trim() || undefined,
        tags: tags
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      await refreshAll();
      const agentsStr = res.discovered.agents?.length ? res.discovered.agents.join(', ') : 'shell';
      showToast(
        `已接入 ${res.node.name} · 自动识别 ${res.discovered.memTotalMb}MB 内存 / Agent: ${agentsStr}`,
      );
      setTarget('');
      setPassword('');
      setName('');
      setTags('');
      onClose();
    } catch (err) {
      const e = err as Error;
      setError(
        e.name === 'AbortError'
          ? '连接超时（25s），请确认 EasyTier IP 可达、目标 sshd 已启动，或改用下方的公钥授权命令。'
          : e.message,
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleCopy = async () => {
    if (!activeCmd) return;
    const ok = await copyToClipboard(activeCmd);
    if (ok) {
      setCopied(true);
      showToast(`已复制 ${osTab === 'windows' ? 'Windows PowerShell' : osTab === 'macos' ? 'macOS' : 'Linux'} 授权命令`);
      setTimeout(() => setCopied(false), 1800);
    } else {
      showToast('复制失败，请手动选中命令复制');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="快速接入 EasyTier 设备"
      subtitle="输入 user@IP 即可自动免密授权、识别内存/GPU/已装 Agent 并完成零守护初始化。"
    >
      <form onSubmit={handleConnect} className="space-y-4">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">目标设备地址</label>
          <Input
            autoFocus
            required
            className="font-mono-code"
            placeholder="例如：user@10.0.0.2 或 dev@192.168.1.10"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
          <p className="text-[11px] text-zinc-500">
            支持粘贴 <span className="font-mono-code text-zinc-400">user@host</span>、<span className="font-mono-code text-zinc-400">user@host:2222</span> 或完整 ssh 命令。
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">
            首次 SSH 密码 <span className="font-normal text-zinc-500">（若已免密可留空）</span>
          </label>
          <Input
            type="password"
            placeholder="仅用于一次性写入中控公钥，不保存"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4 pt-1">
          <button
            type="button"
            onClick={() => setShowPubkey((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>手动粘贴公钥授权命令</span>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showPubkey ? 'rotate-180' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            <span>自定义名称与标签</span>
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
          </button>
        </div>

        {showPubkey && activeCmd && (
          <div className="rounded-xl border border-white/[0.08] bg-black/50 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
                {(
                  [
                    { id: 'linux', label: 'Linux' },
                    { id: 'macos', label: 'macOS' },
                    { id: 'windows', label: 'Windows' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setOsTab(item.id);
                      setCopied(false);
                    }}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                      osTab === item.id
                        ? 'bg-white/[0.12] text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <Button type="button" size="sm" variant="secondary" onClick={() => void handleCopy()}>
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copied ? '已复制' : '复制命令'}
              </Button>
            </div>

            {osTab === 'windows' && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>在 PowerShell 中执行（需已启用 Windows OpenSSH Server）：</span>
                <button
                  type="button"
                  onClick={() => {
                    setWinAdmin((v) => !v);
                    setCopied(false);
                  }}
                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[10.5px] transition-colors cursor-pointer ${
                    winAdmin
                      ? 'border-sky-400/40 bg-sky-400/15 text-sky-200'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {winAdmin ? '管理员账号模式 (ProgramData)' : '普通用户模式 (~/.ssh)'}
                </button>
              </div>
            )}

            {osTab === 'macos' && (
              <div className="text-[11px] text-zinc-400">
                在终端执行即可；若尚未开启 SSH，请先打开「系统设置 → 通用 → 共享 → 远程登录」。
              </div>
            )}

            {osTab === 'linux' && (
              <div className="text-[11px] text-zinc-400">
                在新设备终端执行一次即可免密接入（需已启动 sshd）：
              </div>
            )}

            <pre className="font-mono-code max-h-28 overflow-auto rounded-lg border border-white/[0.06] bg-black/50 p-2.5 whitespace-pre-wrap break-all text-[11px] text-zinc-300">
              {activeCmd}
            </pre>
          </div>
        )}

        {showAdvanced && (
          <div className="grid grid-cols-2 gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] p-3">
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">显示名称（默认自动读 hostname）</label>
              <Input placeholder="主力 GPU 服务器" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-zinc-400">附加标签（逗号分隔）</label>
              <Input className="font-mono-code" placeholder="plc, build" value={tags} onChange={(e) => setTags(e.target.value)} />
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.07]">
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={connecting}>
            {connecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            {connecting ? '正在自动发现并初始化...' : '一键连接并自动配置'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

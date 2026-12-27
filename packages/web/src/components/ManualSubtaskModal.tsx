import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, GitBranch, Sparkles } from 'lucide-react';
import { copyToClipboard } from '../lib/clipboard';
import { useAppStore } from '../store';
import { Badge, Button, Input, Modal } from './ui/primitives';

export function ManualSubtaskModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const showToast = useAppStore(s => s.showToast);
  const [taskId, setTaskId] = useState('');
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [branch, setBranch] = useState('');
  const [worktree, setWorktree] = useState('');
  const [scope, setScope] = useState('');
  const [verify, setVerify] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTaskId(`manual-${Date.now().toString(36)}`);
    setCopied(false);
  }, [open]);

  const prompt = useMemo(() => `你是 Ovis 的子任务 Agent。

开始前依次读取 AGENTS.md、PROJECT_STATUS.md 和 HANDOFF.md。
任务编号：${taskId}
任务标题：${title.trim() || '子任务'}
任务目标：${goal.trim() || '（请先补充任务目标）'}
分支：${branch.trim() || '未指定'}
工作目录：${worktree.trim() || '未指定；并行修改前先确认工作目录隔离'}
允许修改范围：${scope.trim() || '只修改完成当前任务所需文件'}
验证命令：${verify.trim() || '运行最小可行验证并报告真实结果'}

不要删除 data/agenthub.db，不要部署、重启 Hub 或推送 Git。完成后只返回一个不超过 64 KiB 的 JSON 对象，不要使用代码围栏。status 只能是 done、failed 或 blocked；verification 至少包含一条真实结果；无修改或无未完成项时对应数组用空数组。
{"taskId":"${taskId}","status":"done","summary":"完成摘要","files":["修改文件路径"],"verification":["验证命令及结果"],"remaining":["未完成事项"]}`, [taskId, title, goal, branch, worktree, scope, verify]);

  const copyPrompt = async () => {
    if (!goal.trim()) {
      showToast('请先填写任务目标');
      return;
    }
    const ok = await copyToClipboard(prompt);
    if (!ok) {
      showToast('复制失败，请手动选中提示复制');
      return;
    }
    setCopied(true);
    showToast('启动提示已复制；请在宿主中手动新建子会话并粘贴');
  };

  const fieldClass = 'space-y-1.5';
  const labelClass = 'block text-xs font-medium text-zinc-300';
  const textareaClass = 'ovis-tonal-well min-h-20 w-full resize-y rounded-xl border border-white/[0.08] px-3 py-2.5 text-[13px] text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-sky-400/40';

  return (
    <Modal open={open} onClose={onClose} title="准备子任务" maxWidth="max-w-2xl">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge tone="warn"><GitBranch className="h-3 w-3" />人工派发</Badge>
        <span className="text-[11px] text-zinc-500">任务编号 · {taskId}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={fieldClass}>
          <span className={labelClass}>任务标题</span>
          <Input value={title} onChange={event => setTitle(event.target.value)} placeholder="例如：补充恢复回归测试" />
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>分支</span>
          <Input value={branch} onChange={event => setBranch(event.target.value)} placeholder="task/recovery" />
        </label>
        <label className={`${fieldClass} sm:col-span-2`}>
          <span className={labelClass}>任务目标</span>
          <textarea value={goal} onChange={event => setGoal(event.target.value)} className={textareaClass} rows={3}
            placeholder="描述一个可独立完成和验证的工作项" />
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>独立工作目录</span>
          <Input value={worktree} onChange={event => setWorktree(event.target.value)} placeholder="../Ovis-task-recovery" />
        </label>
        <label className={fieldClass}>
          <span className={labelClass}>验证命令</span>
          <Input value={verify} onChange={event => setVerify(event.target.value)} placeholder="npm run test:orchestrate" />
        </label>
        <label className={`${fieldClass} sm:col-span-2`}>
          <span className={labelClass}>允许修改范围</span>
          <Input value={scope} onChange={event => setScope(event.target.value)} placeholder="例如：scripts/ 与对应测试" />
        </label>
      </div>
      <details className="ovis-tonal-well mt-4 rounded-xl border border-white/[0.06] p-3">
        <summary className="cursor-pointer select-none text-xs font-medium text-zinc-300">预览启动提示</summary>
        <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-zinc-400">{prompt}</pre>
      </details>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-zinc-500">
          <Sparkles className="h-3.5 w-3.5 shrink-0" />不会自动创建宿主会话
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>关闭</Button>
          <Button variant="primary" size="sm" disabled={!goal.trim()} onClick={() => void copyPrompt()}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? '已复制' : '复制启动提示'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

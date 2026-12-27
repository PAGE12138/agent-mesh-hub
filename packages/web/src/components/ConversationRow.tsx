import { isComposing } from '../lib/keyboard';
import { memo } from 'react';
import { FolderInput, Hourglass, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { ActivitySignal } from './ActivityBadge';
import type { AgentType } from '@agenthub/shared';
import { AgentIcon } from './AgentIcon';

export interface ConversationActions {
  select: (id: string) => void;
  drag: (id: string | null) => void;
  menu: (id: string, x: number, y: number) => void;
  pin: (id: string) => void;
  rename: (id: string | null, title: string) => void;
  commit: (id: string, title: string) => void;
  remove: (id: string, confirmed: boolean) => void;
}

interface RowProps {
  id: string;
  title: string;
  agent: AgentType;
  nodeName?: string;
  pinned: boolean;
  active: boolean;
  isDragging: boolean;
  isUnread: boolean;
  isRunning: boolean;
  waitLabel: string;
  pendingApprovals: number;
  canAssignWorkspace: boolean;
  confirming: boolean;
  renameDraft?: string;
  actions: ConversationActions;
}

// A status change affects only this row. Session IDs and timestamps are
// deliberately absent from its props, even when the list is reordered.
export const ConversationRow = memo(function ConversationRow({
  id, title, agent, nodeName, pinned, active, isDragging, isUnread, isRunning,
  waitLabel, pendingApprovals, canAssignWorkspace, confirming, renameDraft, actions,
}: RowProps) {
  const isRenaming = renameDraft !== undefined;
  return (
    <div
      role="button"
      aria-current={active || undefined}
      tabIndex={isRenaming ? -1 : 0}
      draggable={!isRenaming}
      title={nodeName ? `${title} · ${nodeName}` : title}
      onDragStart={(e) => {
        if (isRenaming) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.setData('text/ovis-chat-id', id);
        e.dataTransfer.effectAllowed = 'move';
        actions.drag(id);
      }}
      onDragEnd={() => {
        actions.drag(null);
      }}
      onContextMenu={(e) => {
        if (isRenaming) return;
        e.preventDefault();
        actions.menu(id, e.clientX, e.clientY);
      }}
      onClick={() => {
        if (isRenaming) return;
        actions.select(id);
      }}
      onKeyDown={(e) => {
        if (isRenaming || e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          actions.select(id);
        }
      }}
      onDoubleClick={(e) => {
        if (!isRenaming && !(e.target as HTMLElement).closest('button')) actions.rename(id, title);
      }}
      className={`ovis-chat-row group relative flex min-h-10 cursor-pointer items-center justify-between rounded-xl px-2.5 py-1.5 transition-colors duration-150 ${
        isDragging ? 'opacity-45' : ''
      } ${
        isUnread
          ? 'chat-unread-ring text-zinc-100'
          : active
            ? 'ovis-active-rail-pill text-zinc-100'
            : 'text-zinc-300 hover:bg-white/[0.045] hover:text-zinc-100'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/[0.05]">
          {waitLabel ? (
            <Hourglass className="size-4 text-amber-400" />
          ) : isRunning ? (
            <span className="flex text-sky-400" title="运行中"><ActivitySignal /><span className="sr-only">运行中</span></span>
          ) : (
            <AgentIcon agent={agent} className="size-4" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          {isRenaming ? (
            <input
              autoFocus
              className="w-full rounded-md border border-sky-400/50 bg-black/60 px-1.5 py-0.5 text-[13px] text-zinc-100 outline-none select-text caret-auto"
              value={renameDraft}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => actions.rename(id, e.target.value)}
              onBlur={() => actions.commit(id, renameDraft)}
              onKeyDown={(e) => {
                if (isComposing(e.nativeEvent)) return;
                if (e.key === 'Enter') actions.commit(id, renameDraft);
                if (e.key === 'Escape') actions.rename(null, '');
              }}
            />
          ) : (
            <div className="flex items-center gap-1.5">
              <span className={`truncate text-[13px] leading-snug ${active ? 'font-semibold' : 'font-medium'}`}>
                {title}
              </span>
              {waitLabel && (
                <span className="shrink-0 whitespace-nowrap text-[11px] text-amber-400">
                  {waitLabel}
                </span>
              )}
              {pendingApprovals > 0 && (
                <span
                  className="h-2 w-2 shrink-0 rounded-full bg-amber-400 animate-pulse"
                  title={`有 ${pendingApprovals} 项待审批权限请求`}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {!isRenaming && (
        <RowButtons id={id} title={title} pinned={pinned} canAssignWorkspace={canAssignWorkspace}
          confirming={confirming} actions={actions} />
      )}
    </div>
  );
});

const RowButtons = memo(function RowButtons({
  id, title, pinned, canAssignWorkspace, confirming, actions,
}: Pick<RowProps, 'id' | 'title' | 'pinned' | 'canAssignWorkspace' | 'confirming' | 'actions'>) {
  return (
    <div className="ovis-row-actions flex shrink-0 items-center opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100">
      <button
        type="button"
        aria-label={pinned ? '取消置顶' : '置顶对话'}
        onClick={(e) => {
          e.stopPropagation();
          actions.pin(id);
        }}
        className={`shrink-0 whitespace-nowrap rounded-md p-1.5 transition-colors hover:bg-white/[0.08] cursor-pointer ${
          pinned ? 'text-sky-400 hover:text-sky-300' : 'text-zinc-500 hover:text-zinc-200'
        }`}
        title={pinned ? '取消置顶' : '置顶对话'}
      >
        {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
      </button>
      {canAssignWorkspace && (
        <button
          type="button"
          aria-label="移入工作区"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            actions.menu(id, rect.right + 6, rect.top);
          }}
          className="shrink-0 whitespace-nowrap rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
          title="移入工作区"
        >
          <FolderInput className="size-3.5" />
        </button>
      )}
      <button
        type="button"
        aria-label="重命名对话"
        onClick={(e) => {
          e.stopPropagation();
          actions.rename(id, title);
        }}
        className="shrink-0 whitespace-nowrap rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-white/[0.08] hover:text-zinc-200 cursor-pointer"
        title="重命名对话"
      >
        <Pencil className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label={confirming ? '确认删除对话' : '删除对话'}
        onClick={(e) => {
          e.stopPropagation();
          actions.remove(id, confirming);
        }}
        className={`shrink-0 whitespace-nowrap rounded-md p-1.5 transition-colors cursor-pointer ${
          confirming
            ? 'bg-red-500/18 text-red-300 text-[11px] font-medium px-1.5 whitespace-nowrap'
            : 'text-zinc-500 hover:bg-white/[0.08] hover:text-red-400'
        }`}
        title={confirming ? '再次点击确认删除' : '删除对话'}
      >
        {confirming ? '确认' : <Trash2 className="size-3.5" />}
      </button>
    </div>
  );
});

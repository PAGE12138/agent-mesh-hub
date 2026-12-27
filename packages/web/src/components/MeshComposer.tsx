import { isComposing } from '../lib/keyboard';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { ArrowUp, CornerUpLeft, Loader2 } from 'lucide-react';
import { api } from '../api';
import { useAppStore } from '../store';
import { meshAttempt, type MeshDraft, type MeshEdit, type MeshTarget } from '../lib/mesh';
import { AgentIcon } from './AgentIcon';
import { ModelPickerPopover } from './ModelPickerPopover';
import { ReasoningEffortPopover } from './ReasoningEffortPopover';

export function MeshComposer({
  chatId, targets, target, busy, draft, edit, input, onSend,
}: {
  chatId: string;
  targets: MeshTarget[];
  target: MeshTarget;
  busy: boolean;
  draft?: MeshDraft;
  edit: (action: MeshEdit) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(new Set<string>());
  const { key, nodeName, nodeId, agent, childId } = target;
  const peer = draft?.peers[key];
  const notify = childId ? peer?.notify ?? false : draft?.notify ?? true;
  const model = peer?.settings?.model ?? target.model ?? '';
  const reasoningEffort = agent === 'codex' || agent === 'claude'
    ? peer?.settings?.reasoningEffort ?? target.reasoningEffort ?? '' : '';
  const pending = peer?.sending ? undefined : peer?.pending;
  const targetIndex = targets.indexOf(target);
  const text = peer?.text ?? '';
  const sending = peer?.sending ?? false;
  const { showToast, upsertDelegationLocal } = useAppStore.getState();

  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [key, targetIndex]);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [input, key, text]);

  async function send(retryPending = false) {
    if (sending || inFlight.current.has(key) || retryPending !== !!pending) return;
    if (!pending && !text.trim()) return;
    const attempt = pending ?? meshAttempt(text, notify, peer?.retry, { model, reasoningEffort });
    inFlight.current.add(key);
    edit({ kind: 'send', key, attempt });
    onSend();
    try {
      const { delegation } = await api.sendDelegationMessage(chatId, {
        targetNodeId: nodeId, targetAgent: agent, childId, ...attempt,
      });
      // The creation response has no steps. SSE can already have supplied them.
      if (delegation.status !== 'running' || !useAppStore.getState().delegations.some(d => d.id === delegation.id)) {
        upsertDelegationLocal(delegation);
      }
      edit({ kind: 'finish', key, text: '' });
    } catch (e) {
      const status = (e as { status?: number })?.status;
      const rejected = status === 400 || status === 403 || status === 404 || status === 409;
      edit({ kind: 'finish', key, text: pending?.prompt ?? text, retry: rejected && !pending ? undefined : attempt });
      showToast(`发送给 ${nodeName} 失败，草稿已保留 · ${(e as Error).message}`);
    } finally {
      inFlight.current.delete(key);
    }
  }

  return (
    <div className="shrink-0 border-t border-white/[0.07] px-3 py-2.5 sm:px-5 sm:py-3">
      <div className="mx-auto max-w-3xl space-y-2">
        <div className="flex min-w-0 items-center gap-2">
          {childId ? <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-zinc-400">
            <AgentIcon agent={agent} className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{nodeName} / {agent}</span>
          </div> : <div role="group" aria-label="追问对象" className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto p-0.5">
            {targets.map(p => (
              <button key={p.key} type="button" ref={key === p.key ? selected : null}
                title={p.nodeName + ' / ' + p.agent} aria-pressed={key === p.key}
                aria-description={draft?.peers[p.key]?.text || draft?.peers[p.key]?.pending ? '有草稿' : undefined}
                onClick={() => edit({ kind: 'select', key: p.key })}
                className={`inline-flex h-8 max-w-[185px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs transition-colors ${
                  key === p.key ? 'ovis-active-chip font-medium' : 'ovis-ghost-pill text-zinc-400 hover:text-zinc-100'
                }`}>
                <AgentIcon agent={p.agent} className="h-3.5 w-3.5" />
                <span className="truncate">{p.nodeName}</span>
                <span className="shrink-0 text-[11px]">{p.agent}</span>
                {(draft?.peers[p.key]?.text || draft?.peers[p.key]?.pending) && key !== p.key && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />}
              </button>
            ))}
          </div>}
          <button type="button" aria-pressed={notify} aria-label="完成后回传主控" title="完成后回传主控"
            onClick={() => edit(childId ? { kind: 'childNotify', key, enabled: !notify } : { kind: 'notify', enabled: !notify })}
            className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2 text-[11.5px] ${
              notify ? 'ovis-active-chip' : 'ovis-pill-surface text-zinc-400'
            }`}>
            <CornerUpLeft className="h-3.5 w-3.5" />
            <span><span className="hidden lg:inline">完成后</span>回传主控</span>
            <span aria-hidden className={`ml-0.5 flex h-3 w-5 items-center rounded-full p-0.5 ${notify ? 'justify-end bg-sky-400' : 'bg-zinc-500'}`}>
              <span className="h-2 w-2 rounded-full bg-white" />
            </span>
          </button>
        </div>
        {pending && (
          <div role="status" className="ovis-tonal-well flex min-w-0 items-center gap-2 rounded-xl px-2 py-1 text-xs">
            <span className="shrink-0 text-amber-400">待确认</span>
            <span className="min-w-0 flex-1 truncate text-zinc-300" title={pending.prompt}>{pending.prompt}</span>
            <button type="button" onClick={() => void send(true)}
              className="ovis-ghost-pill h-7 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2 text-sky-400">重试原追问</button>
            <button type="button" onClick={() => edit({ kind: 'dismiss', key })}
              className="ovis-ghost-pill h-7 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2 text-zinc-400">忽略</button>
          </div>
        )}
        <div className="ovis-composer rounded-2xl px-3 py-2">
          <textarea ref={input} rows={1} value={text} aria-label={childId ? '子对话消息' : `给 ${nodeName} / ${agent} 追问`}
            onChange={e => edit({ kind: 'edit', key, text: e.target.value })}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !isComposing(e.nativeEvent)) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={busy ? '对方忙碌，发送后排队' : childId ? '发送子对话消息' : `${target.fresh ? '发送给' : '追问'} ${nodeName} / ${agent}`}
            className="block max-h-[min(16dvh,128px)] min-h-8 w-full resize-none bg-transparent py-1 text-base leading-6 text-zinc-100 outline-none placeholder:text-zinc-500 md:text-[13.5px]" />
          <div key={key} className="mt-1 flex flex-wrap items-center gap-1.5 max-sm:[&>div:first-child>button>span]:max-w-[20vw] max-[400px]:[&>div>button]:px-1.5 max-[400px]:[&>div>button>svg:last-child]:hidden">
            <ModelPickerPopover nodeId={nodeId} agent={agent} selectedModel={model} placement="top"
              onSelect={next => edit({ kind: 'settings', key, settings: { model: next, reasoningEffort } })} />
            <ReasoningEffortPopover agent={agent} value={reasoningEffort} placement="top"
              onChange={next => edit({ kind: 'settings', key, settings: { model, reasoningEffort: next } })} />
            <button type="button" aria-label={childId ? '发送子对话消息' : '发送给远端 Agent'} disabled={!text.trim() || sending || !!pending}
              onClick={() => void send()}
              className="ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-xl bg-zinc-100 text-zinc-950 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-35">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

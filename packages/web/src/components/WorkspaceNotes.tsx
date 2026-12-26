import { NOTE_CONTENT_LIMIT, NOTE_TITLE_LIMIT, type WorkspaceNote, type WorkspaceRecord } from '@agenthub/shared';
import { Check, ChevronLeft, List, Loader2, NotebookPen, Plus, Search, Trash2, X } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { cn } from '../lib/cn';
import { createWorkspaceNotes, hasChanges, searchNotes } from '../lib/workspace-notes';
import { Button, Input, useBackdropClose } from './ui/primitives';

const modified = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const NoteList = memo(function NoteList({ matches, activeId, disabled, onSelect }: {
  matches: WorkspaceNote[];
  activeId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  return matches.map(note => {
    const title = note.title.trim();
    const preview = note.content.trim().slice(0, 100);
    const [first, ...rest] = preview.split('\n');
    const excerpt = title ? preview : rest.join(' ').trim();
    return (
      <button type="button" key={note.id} aria-current={activeId === note.id ? 'true' : undefined}
        disabled={disabled} onClick={() => onSelect(note.id)}
        className={cn('block w-full shrink-0 cursor-pointer whitespace-nowrap rounded-xl px-3 py-2.5 text-left transition-colors',
          activeId === note.id ? 'ovis-active-row' : 'hover:bg-white/[0.06]')}>
        <span className="block truncate text-[13px] font-medium">{title || first}</span>
        {excerpt && <span className="mt-1 block truncate text-xs leading-5 text-zinc-400">{excerpt}</span>}
        <span className="mt-1 block text-[11px] tabular-nums text-zinc-500">{modified.format(note.updatedAt)}</span>
      </button>
    );
  });
});

export function WorkspaceNotes({ workspace, onClose }: { workspace: WorkspaceRecord; onClose: () => void }) {
  const [editor] = useState(() => createWorkspaceNotes(workspace.id));
  const state = useStore(editor.store);
  const { notes, draft, saving, locked, error, conflict } = state;
  const dirty = hasChanges(state);
  const [query, setQuery] = useState('');
  const matches = useMemo(() => searchNotes(notes, query), [notes, query]);
  const [showList, setShowList] = useState(false);
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null);
  const [composing, setComposing] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    void editor.load();
    return () => {
      editor.suspend();
      el.close();
    };
  }, [editor]);

  useEffect(() => {
    if (!dirty || composing || saving || locked || error || confirm) return;
    const timer = window.setTimeout(() => void editor.save(), 600);
    return () => window.clearTimeout(timer);
  }, [editor, draft, dirty, composing, saving, locked, error, confirm]);

  useEffect(() => {
    if (!dirty && !saving) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving]);

  async function close() {
    if (confirm) return setConfirm(null);
    if (!draft || await editor.flush()) onClose();
    else setShowList(false);
  }
  const backdrop = useBackdropClose(() => void close());

  const select = useCallback(async (id?: string) => {
    if (confirm || !await editor.select(id)) return;
    setShowList(false);
    if (!id) {
      setQuery('');
      requestAnimationFrame(() => title.current?.focus());
    }
  }, [confirm, editor]);

  return (
    <dialog
      ref={dialog} aria-label="工作区笔记"
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 text-zinc-100 backdrop:bg-transparent"
      onCancel={e => { e.preventDefault(); void close(); }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === 'Enter' && e.target === title.current) body.current?.focus();
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          if (!confirm && !locked) void editor.save();
        }
      }}
    >
      <div className="ovis-modal-backdrop flex h-full items-center justify-center sm:p-5" {...backdrop}>
        <div className="ovis-modal-surface flex h-full w-full max-w-4xl flex-col overflow-hidden sm:h-[78dvh] sm:max-h-[720px] sm:rounded-2xl">
          <header className="flex shrink-0 items-center gap-2 border-b border-white/[0.08] px-3 py-3 sm:px-5">
            <NotebookPen className="mr-1 hidden h-4 w-4 shrink-0 text-sky-400 sm:block" />
            <Button variant="ghost" size="sm" className="w-8 px-0 sm:hidden" disabled={!draft || locked || !!confirm}
              aria-label={showList ? '返回笔记' : '笔记列表'} onClick={async () => {
                if (showList || await editor.flush()) setShowList(!showList);
              }}>
              {showList ? <ChevronLeft size={17} /> : <List size={17} />}
            </Button>
            <h2 className="shrink-0 text-sm font-semibold">工作区笔记</h2>
            <span className="min-w-0 flex-1 truncate text-xs text-zinc-400" title={workspace.name}>{workspace.name}</span>
            <Button size="sm" aria-label="新建笔记" title="新建笔记" className="px-2" disabled={!draft || locked || !!confirm}
              onClick={() => void select()}>
              <Plus size={15} /><span className="hidden sm:inline">新建笔记</span>
            </Button>
            <Button variant="ghost" size="sm" className="w-7 px-0" aria-label="关闭笔记" title="关闭" onClick={() => void close()}>
              <X size={16} />
            </Button>
          </header>

          {!draft ? (
            <div className="flex flex-1 items-center justify-center gap-3 text-sm text-zinc-400">
              {error ? <><span role="alert">{error}</span><Button onClick={() => void editor.load()}>重试</Button></>
                : <Loader2 aria-label="加载笔记" className="h-5 w-5 animate-spin" />}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1">
              <nav aria-label="笔记目录" className={cn(
                'w-full shrink-0 flex-col gap-3 bg-[var(--ovis-tonal)] p-3 sm:flex sm:w-56 sm:border-r sm:border-white/[0.08] md:w-64',
                showList ? 'flex' : 'hidden',
              )}>
                <div className="relative">
                  <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <Input type="search" aria-label="搜索笔记" placeholder="搜索笔记" value={query}
                    className="h-9 rounded-lg pl-9" onChange={e => setQuery(e.target.value)} />
                </div>
                <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
                  {!matches.length && (
                    <div className="py-8 text-center text-xs text-zinc-500">{query.trim() ? '未找到笔记' : '暂无笔记'}</div>
                  )}
                  <NoteList matches={matches} activeId={draft.id} disabled={locked || !!confirm} onSelect={select} />
                </div>
              </nav>

              <section className={cn('min-w-0 flex-1 flex-col sm:flex', showList ? 'hidden' : 'flex')}
                onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}>
                <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 sm:p-7">
                  <input key={'title-' + draft.id} ref={title} aria-label="笔记标题" placeholder="笔记标题" value={draft.title}
                    readOnly={locked || !!confirm} maxLength={NOTE_TITLE_LIMIT}
                    onChange={e => editor.edit({ title: e.target.value })}
                    className="w-full border-b border-white/[0.08] bg-transparent pb-3 text-xl font-semibold tracking-tight outline-none placeholder:text-zinc-500 focus:border-sky-400/40" />
                  <textarea key={draft.id} ref={body} aria-label="笔记正文" placeholder="写点什么…" value={draft.content}
                    readOnly={locked || !!confirm}
                    onChange={e => editor.edit({ content: e.target.value })}
                    className="min-h-0 w-full flex-1 resize-none bg-transparent text-base leading-7 text-zinc-200 outline-none placeholder:text-zinc-500 sm:text-[15px]" />
                </div>
                {error && !confirm && (
                  <div role="alert" className="flex flex-wrap items-center gap-2 px-4 pb-3 text-xs text-red-300">
                    <span className="mr-auto break-words">{error}</span>
                    {dirty && <Button size="sm" disabled={locked} onClick={() => setConfirm('discard')}>放弃更改</Button>}
                    {conflict && dirty
                      ? <Button size="sm" disabled={locked} onClick={() => void editor.saveCopy()}>另存为新笔记</Button>
                      : <Button size="sm" disabled={locked} onClick={() => void (dirty ? editor.save() : editor.load())}>
                          {dirty ? '重试' : '重新加载'}
                        </Button>}
                  </div>
                )}
                <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-white/[0.08] px-4 py-3 sm:px-6">
                  {confirm ? (
                    <>
                      <span className="mr-auto text-xs text-zinc-300">{confirm === 'delete' ? '删除这篇笔记？' : '放弃未保存的更改？'}</span>
                      <Button size="sm" onClick={() => setConfirm(null)}>取消</Button>
                      <Button size="sm" variant="danger" onClick={() => {
                        setConfirm(null);
                        if (confirm === 'delete') void editor.remove();
                        else editor.discard();
                      }}>{confirm === 'delete' ? '确认删除' : '确认放弃'}</Button>
                    </>
                  ) : (
                    <>
                      {draft.version > 0 && (
                        <Button size="sm" variant="ghost" aria-label="删除笔记" title="删除笔记" disabled={locked || saving || conflict}
                          className="w-8 px-0 hover:text-red-400" onClick={() => setConfirm('delete')}>
                          <Trash2 size={15} />
                        </Button>
                      )}
                      <span className="mr-auto text-xs tabular-nums text-zinc-500">
                        {draft.content.length.toLocaleString()}{draft.content.length >= NOTE_CONTENT_LIMIT && ' / ' + NOTE_CONTENT_LIMIT.toLocaleString()} 字
                      </span>
                      <span role="status" className="flex items-center gap-1 text-xs text-zinc-400">
                        {saving ? '保存中…' : dirty ? '未保存' : draft.version > 0 && <><Check size={13} />已保存</>}
                      </span>
                      <Button variant="primary" size="sm" onClick={() => void editor.save()} title="保存 (Ctrl / ⌘ + S)"
                        disabled={!dirty || saving || locked || conflict}>保存</Button>
                    </>
                  )}
                </footer>
              </section>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}

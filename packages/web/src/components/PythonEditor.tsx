import { isComposing } from '../lib/keyboard';
import { useMemo, useRef, type KeyboardEvent } from 'react';
import hljs from 'highlight.js/lib/core';
import python from 'highlight.js/lib/languages/python';

const syntax = hljs.newInstance();
syntax.registerLanguage('python', python);

export function PythonEditor({ value, change, readOnly, run, className }: {
  value: string; change: (value: string) => void; readOnly: boolean;
  run?: () => void; className: string;
}) {
  const releaseTab = useRef(false);
  const numbers = useRef<HTMLDivElement>(null);
  const paint = useRef<HTMLDivElement>(null);
  const html = useMemo(() => syntax.highlight(value, { language: 'python' }).value, [value]);
  const lines = value.split('\n').length;
  function edit(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isComposing(e.nativeEvent)) return;
    const leave = releaseTab.current && e.key === 'Tab';
    releaseTab.current = e.key === 'Escape';
    if (leave || readOnly || e.altKey) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && run) {
      e.preventDefault();
      if (value.trim()) run();
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    const el = e.currentTarget;
    const start = el.selectionStart, end = el.selectionEnd;
    const before = value.slice(0, start);
    const line = before.slice(before.lastIndexOf('\n') + 1);
    let insert = '';
    if (e.key === 'Tab') {
      if (e.shiftKey || value.slice(start, end).includes('\n')) {
        const from = start - line.length;
        const to = end > start && value[end - 1] === '\n' ? end - 1 : end;
        insert = value.slice(from, to).replace(/^ {0,4}/gm, s => e.shiftKey ? '' : '    ' + s);
        el.setSelectionRange(from, to);
      } else insert = ' '.repeat(4 - line.length % 4);
    } else if (e.key === 'Enter') {
      insert = '\n' + (line.match(/^[ \t]*/)?.[0] || '') + (/:\s*(#.*)?$/.test(line) ? '    ' : '');
    } else if (e.key === 'Backspace' && start === end && /^ {2,}$/.test(line)) {
      el.setSelectionRange(start - (line.length % 4 || 4), end);
    } else return;
    e.preventDefault();
    const left = el.selectionStart;
    const range = el.selectionEnd - left;
    if (value.length - range + insert.length > el.maxLength) return;
    // Keep keyboard edits in the browser undo history where available.
    if (!document.execCommand(insert ? 'insertText' : 'delete', false, insert)) {
      el.setRangeText(insert, left, left + range, 'end');
      change(el.value);
    }
    if (insert.includes('\n') && e.key === 'Tab') el.setSelectionRange(left, left + insert.length);
  }

  return (
    <div className={'python-editor flex overflow-hidden rounded-xl border border-[var(--ovis-card-border)] bg-[var(--ovis-canvas)] focus-within:border-[var(--ovis-active-bar)] ' + className}>
      <div aria-hidden ref={numbers} className="shrink-0 select-none overflow-hidden border-r border-[var(--ovis-divider)] bg-[var(--ovis-tonal)] px-2 py-3 text-right text-zinc-500">
        {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
      </div>
      <div className="relative min-w-0 flex-1">
        <div ref={paint} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden p-3 text-zinc-100"
          dangerouslySetInnerHTML={{ __html: html + '\n ' }} />
        <textarea aria-label="练习代码" aria-description="Tab 缩进，先按 Escape 再按 Tab 离开编辑器" spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off"
          placeholder="# 在这里写 Python 代码" maxLength={16000} readOnly={readOnly} value={value}
          className="absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent p-3 placeholder:text-zinc-500"
          onChange={e => change(e.target.value)} onKeyDown={edit}
          onScroll={e => {
            const { scrollTop, scrollLeft } = e.currentTarget;
            if (numbers.current) numbers.current.scrollTop = scrollTop;
            paint.current?.scrollTo(scrollLeft, scrollTop);
          }} />
      </div>
    </div>
  );
}

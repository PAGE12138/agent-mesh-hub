import type { ClipboardEvent } from 'react';
import { setClipboardData } from './clipboard';

// Work on a detached copy. KaTeX needs its original MathML for accessibility
// and its TeX annotation for plain-text selections.
function cleanMath(math: Element) {
  math.setAttribute('xmlns', 'http://www.w3.org/1998/Math/MathML');
  math.querySelectorAll('annotation, annotation-xml').forEach(node => node.remove());
  const semantics = math.querySelector('semantics');
  if (semantics) semantics.replaceWith(...semantics.childNodes);
}

export function equationMathML(equation: HTMLElement) {
  const math = equation.querySelector('math')?.cloneNode(true);
  if (!(math instanceof Element)) return;
  cleanMath(math);
  return new XMLSerializer().serializeToString(math);
}

function equationAt(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest('.katex');
}

function mathFragment(range: Range, sources?: Map<Element, string>) {
  const fragment = document.createElement('div');
  fragment.append(range.cloneContents());
  if (!fragment.querySelector('.katex math')) return;
  fragment.querySelectorAll('[data-copy-ignore],button,svg,iframe').forEach(control => control.remove());
  for (const equation of fragment.querySelectorAll('.katex')) {
    const math = equation.querySelector('math');
    if (!math) continue;
    sources?.set(math, math.querySelector('annotation')?.textContent || math.textContent || '');
    cleanMath(math);
    (equation.closest('.katex-display') ?? equation).replaceWith(math);
  }
  return fragment;
}

function mathHTML(fragment: HTMLElement) {
  // Word's XML reader doesn't know HTML named entities.
  return fragment.innerHTML.replaceAll('&nbsp;', '&#160;');
}

export function messageMathHTML(body?: HTMLElement | null) {
  const root = body?.querySelector('.prose-chat');
  if (!root?.querySelector('.katex math')) return;
  const range = document.createRange();
  range.selectNodeContents(root);
  const fragment = mathFragment(range);
  return fragment && mathHTML(fragment);
}

export function copyMathSelection(event: ClipboardEvent<HTMLElement>) {
  const selection = window.getSelection();
  if (!event.clipboardData || !selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0).cloneRange();
  if (!event.currentTarget.contains(range.commonAncestorContainer) || !event.currentTarget.querySelector('.katex')) return;

  // Expand partial fractions, scripts and radicals without changing the live selection.
  const start = equationAt(range.startContainer);
  const end = equationAt(range.endContainer);
  if (start) range.setStartBefore(start);
  if (end) range.setEndAfter(end);
  const sources = new Map<Element, string>();
  const fragment = mathFragment(range, sources);
  if (!fragment) return;

  const html = mathHTML(fragment);
  for (const [math, source] of sources) math.replaceWith(source);
  fragment.querySelectorAll('br,pre,p,li,tr,h1,h2,h3,h4,h5,h6').forEach(block => {
    if (!block.nextSibling?.textContent?.startsWith('\n')) block.after('\n');
  });
  fragment.querySelectorAll('th:not(:last-child),td:not(:last-child)').forEach(cell => cell.after('\t'));
  setClipboardData(event, fragment.textContent.replace(/\n+$/, ''), html);
}

import type { ClipboardEvent } from 'react';
import { setClipboardData } from './clipboard';

// Work on a detached copy. KaTeX needs its original MathML for accessibility
// and its TeX annotation for plain-text selections.
function cleanMath(math: Element) {
  math.setAttribute('xmlns', 'http://www.w3.org/1998/Math/MathML');
  math.querySelectorAll('annotation, annotation-xml').forEach(node => node.remove());
  const semantics = math.querySelector('semantics');
  if (semantics) semantics.replaceWith(...semantics.childNodes);

  // KaTeX emits a four-cell layout for \tag. Word imports that mtable as a
  // matrix and drops its spacer widths. Leave actual matrices inside the body.
  const table = math.firstElementChild;
  if (table?.localName !== 'mtable' || table.getAttribute('width') !== '100%' || table.childElementCount !== 1) return;
  const cells = table.firstElementChild!.children;
  if (cells.length !== 4 || cells[0].getAttribute('width') !== '50%' || cells[2].getAttribute('width') !== '50%') return;
  const label = cells[3].textContent.trim();
  if (!label) return;
  table.replaceWith(...cells[1].childNodes);
  return label;
}

// Inline attributes survive the trip through the HTML clipboard into Word.
function numberedRow(math: Element, label: string) {
  const table = document.createElement('table');
  table.setAttribute('width', '100%');
  table.setAttribute('border', '0');
  table.setAttribute('cellspacing', '0');
  table.setAttribute('cellpadding', '0');
  table.style.borderCollapse = 'collapse';
  const row = table.insertRow();
  const left = row.insertCell();
  const center = row.insertCell();
  const right = row.insertCell();
  left.width = right.width = '15%';
  center.width = '70%';
  center.align = 'center';
  right.align = 'right';
  right.vAlign = 'middle';
  right.noWrap = true;
  const number = document.createElement('span');
  number.style.cssText = 'border-left: 1px solid #888; padding-left: 0.5em';
  number.textContent = label;
  right.append(number);
  center.append(math);
  return table;
}

export function equationClipboard(equation: HTMLElement) {
  const math = equation.querySelector('math')?.cloneNode(true);
  if (!(math instanceof Element)) return;
  const label = cleanMath(math);
  const serializer = new XMLSerializer();
  if (!label) {
    const xml = serializer.serializeToString(math);
    return { text: xml, html: xml };
  }
  const html = numberedRow(math, label).outerHTML;
  // Keep the Word numbering operator in the standalone MathML fallback.
  const operator = document.createElementNS(math.namespaceURI, 'mo');
  operator.textContent = '#';
  const number = document.createElementNS(math.namespaceURI, 'mtext');
  number.textContent = label;
  math.append(operator, number);
  return { text: serializer.serializeToString(math), html };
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
    const source = math.querySelector('annotation')?.textContent || math.textContent || '';
    const label = cleanMath(math);
    const output = label ? numberedRow(math, label) : math;
    sources?.set(output, source);
    (equation.closest('.katex-display') ?? equation).replaceWith(output);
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

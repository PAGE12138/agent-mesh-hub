export function setClipboardData(event: Pick<ClipboardEvent, 'clipboardData' | 'preventDefault'>, text: string, html: string) {
  if (!event.clipboardData) return false;
  event.clipboardData.setData('text/plain', text);
  event.clipboardData.setData('text/html', html);
  event.preventDefault();
  return true;
}

/**
 * Copy text to system clipboard on both HTTPS/localhost (Clipboard API)
 * and plain HTTP LAN/EasyTier origins (execCommand fallback).
 */
export async function copyToClipboard(text: string, html?: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
      if (html) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        })]);
      } else {
        await navigator.clipboard.writeText(text);
      }
      return true;
    }
  } catch {
    // Fall back to legacy textarea selection copy
  }

  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  const previous = document.activeElement;
  let richCopied = false;
  try {
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    if (html) ta.addEventListener('copy', event => {
      richCopied = setClipboardData(event, text, html);
    });
    return document.execCommand('copy') && (!html || richCopied);
  } catch {
    return false;
  } finally {
    ta.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

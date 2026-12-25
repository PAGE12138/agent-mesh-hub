export interface PreviewArtifact {
  title: string;
  kind: 'svg' | 'html';
  code: string;
}

const PREVIEW_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:" />`;

export function buildPreviewSrcDoc(kind: 'svg' | 'html', code: string, lightBg: boolean): string {
  if (kind === 'html') {
    if (/<head[\s>]/i.test(code)) {
      return code.replace(/<head([^>]*)>/i, `<head$1>${PREVIEW_CSP_META}`);
    }
    return `<!doctype html><html><head><meta charset="utf-8" />${PREVIEW_CSP_META}</head><body>${code}</body></html>`;
  }
  const bg = lightBg ? '#ffffff' : '#0f1117';
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
${PREVIEW_CSP_META}
<style>
  html, body {
    margin: 0; padding: 16px; width: 100%; height: 100%; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center;
    background: ${bg}; overflow: auto;
  }
  svg { max-width: 100%; max-height: 100%; height: auto; display: block; }
</style>
</head>
<body>${code}</body>
</html>`;
}

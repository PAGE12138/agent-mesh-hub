// remark-math's single-dollar mode also matches prices. Require non-space
// boundaries and leave currency ranges like $5–$10 and escaped dollars alone.
const inlineMath = /(?<!\\)\\\((.+?)\\\)|(?<![\\$])\$(?![\s$])((?:[^$\\\n]|\\.)+?)(?<!\s)\$(?![$\d])/g;

export function hasMath(text: string) {
  return /\\\[|\$\$/.test(text) || text.search(inlineMath) !== -1;
}

// Accept Word's #(1) and #（1） at the end of a display. Only recognize
// unmarked numbers outside the delimiters so f(1) stays part of the formula.
function displayMath(expression: string, suffix = '') {
  let body = expression.trim();
  const marker = /(?<!\\)#[ \t]*(\([\p{L}\p{N}._:–-]+\)|（[\p{L}\p{N}._:–-]+）)$/u.exec(body);
  const label = suffix || marker?.[1];
  if (label && !/\\tag\*?\s*\{/.test(body)) {
    if (marker) body = body.slice(0, marker.index).trimEnd();
    body += `\\tag*{${label}}`;
  }
  return `$$\n${body}\n$$`;
}

export function normalizeMath(text: string) {
  return text
    .replace(/^ {0,3}(?:\$\$((?:(?!\$\$)[\s\S])+?)\$\$|\\\[((?:(?!\\\])[\s\S])+?)\\\])[ \t]*(?:#?[ \t]*(\([\p{L}\p{N}._:–-]+\)|（[\p{L}\p{N}._:–-]+）))?[ \t]*$/gmu,
      (_, dollars, brackets, suffix) => displayMath(dollars ?? brackets, suffix))
    .replace(/(?<!\\)\\\[([\s\S]+?)\\\]/g, (_, expr: string) => `\n${displayMath(expr)}\n`)
    .replace(inlineMath, (_, parens: string, dollars: string) => `$$${(parens || dollars).trim()}$$`);
}

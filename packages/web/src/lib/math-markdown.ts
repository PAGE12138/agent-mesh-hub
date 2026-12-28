// remark-math's single-dollar mode also matches prices. Require non-space
// boundaries and leave currency ranges like $5–$10 and escaped dollars alone.
const inlineMath = /(?<!\\)\\\((.+?)\\\)|(?<![\\$])\$(?![\s$])((?:[^$\\\n]|\\.)+?)(?<!\s)\$(?![$\d])/g;

export function hasMath(text: string) {
  return /\\\[|\$\$/.test(text) || text.search(inlineMath) !== -1;
}

export function normalizeMath(text: string) {
  return text
    // A display fence must be on its own line for remark-math.
    .replace(/^ {0,3}\$\$[ \t]*(\S[^\n]*?)\$\$[ \t]*$/gm, (line, expr: string) =>
      expr.includes('$$') ? line : `$$\n${expr.trim()}\n$$`)
    .replace(/(?<!\\)\\\[([\s\S]+?)\\\]/g, (_, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
    .replace(inlineMath, (_, parens: string, dollars: string) => `$$${(parens || dollars).trim()}$$`);
}

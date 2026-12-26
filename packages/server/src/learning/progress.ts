import { randomUUID } from 'node:crypto';
import { lstatSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { checkedPath, maxLog, readWorkspaceFile } from './workspace.js';
import type { DailyReport } from './types.js';

const stateFile = 'LEARNING_STATE.md';
const logFile = 'STUDY_LOG.md';
const oneLine = (s: string) => s.replace(/[\r\n\x00-\x1f]+/g, ' ').trim().slice(0, 800);
const eol = (text: string) => text.includes('\r\n') ? '\r\n' : '\n';

export function patchState(original: string, report: DailyReport) {
  const nl = eol(original);
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  let text = original.slice(bom.length) || '# 学习状态' + nl;
  for (const [name, value] of [['最后更新', report.date], ['当前行动', oneLine(report.nextAction)]]) {
    const inline = new RegExp('^([ \\t]*(?:#{1,6}[ \\t]+)?(?:[-*+][ \\t]+)?(?:\\*\\*)?' + name
      + '(?:\\*\\*)?[ \\t]*[：:](?:\\*\\*)?[ \\t]*)[^\\r\\n]*', 'm');
    const heading = new RegExp('^(#{1,6})[ \\t]+(?:\\*\\*)?' + name + '(?:\\*\\*)?[ \\t]*(?:\\r?\\n|$)', 'm');
    const match = text.match(heading);
    if (inline.test(text)) text = text.replace(inline, (_, prefix) => prefix + value);
    else if (match) {
      const start = match.index! + match[0].length;
      const tail = text.slice(start);
      const end = tail.search(/^(?:#{1,6}[ \t]+|(?:[-*+] )?(?:\*\*)?(?:最后更新|当前行动|目标|学习者长期要求|长期要求|偏好|已完成|下一步)(?:\*\*)?[：:])/m);
      text = text.slice(0, start) + (match[0].endsWith('\n') ? '' : nl) + value + nl
        + (end < 0 ? '' : nl + tail.slice(end));
    } else text += (text.endsWith('\n') ? '' : nl) + name + '：' + value + nl;
  }
  return bom + text;
}

export function insertLog(original: string, report: DailyReport) {
  const nl = eol(original);
  const history = original || '# 学习记录' + nl + '> 按日期倒序记录' + nl;
  // Use offsets into the unmodified source. Never split and rejoin old entries.
  let offset = history.startsWith('\uFEFF') ? 1 : 0;
  let explanation = false;
  while (offset < history.length) {
    const newline = history.indexOf('\n', offset);
    const end = newline === -1 ? history.length : newline + 1;
    const line = history.slice(offset, end).trim();
    if (line && !/^#\s+(?!\d{4})/.test(line) && !line.startsWith('>') && !/^---+$/.test(line)
        && !/^(?:##\s*说明|(?:[-*]\s*)?(?:说明|记录规则|记录方式)[：:])/.test(line)) {
      if (explanation || /^(?:#|[-*]|\d{4}[-年/])/u.test(line)) break;
      explanation = true;
    }
    offset = end;
  }
  const g = report.grading;
  const block = [
    '## ' + report.date + ' · Week ' + report.week + ' Day ' + report.day,
    '- 用时：' + report.minutes + ' 分钟',
    '- 产出路径：' + ([...new Set(report.outputs.map(r => r.path))].join('、') || '无'),
    '- 实际输出：' + (report.outputs.map(r => oneLine(r.path + ' exit=' + r.exit_code + ' stdout=' +
      JSON.stringify(r.stdout.slice(0, 300)) + ' stderr=' + JSON.stringify(r.stderr.slice(-300)))).join('；') || '未运行'),
    '- 独立完成：' + (report.independent.map(oneLine).join('、') || '暂无核验记录'),
    '- 测试得分：' + g.total + '/100（' + g.scores.map(s => s.earned + '/' + s.points).join('，') + '）',
    '- 卡点：' + report.difficulties.map(oneLine).join('、'),
    '- 下次第一步：' + oneLine(report.nextAction), '', '',
  ].join(nl);
  const head = history.slice(0, offset);
  return head + (head.endsWith('\n') || head === '' || head === '\uFEFF' ? '' : nl) + block + history.slice(offset);
}

function existing(root: string, file: string) {
  try { return readWorkspaceFile(root, file); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}

export function snapshot(root: string) {
  return { state: existing(root, stateFile), log: existing(root, logFile) };
}

function replace(root: string, file: string, value: string) {
  const target = checkedPath(root, file);
  const tmp = checkedPath(root, file + '-' + randomUUID() + '.tmp');
  try {
    writeFileSync(tmp, value, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(tmp, target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST' && lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
    throw err;
  }
}

// One synchronous commit on the Hub. Roll back already-renamed files on any
// subsequent error, including failure to commit the SQLite session.
export function recordDailyAssessment(root: string, report: DailyReport, before: ReturnType<typeof snapshot>, save: () => void) {
  const changes = [
    { file: stateFile, old: before.state, next: patchState(before.state ?? '', report), limit: 256 * 1024 },
    { file: logFile, old: before.log, next: insertLog(before.log ?? '', report), limit: maxLog },
  ];
  for (const c of changes) {
    if (Buffer.byteLength(c.next) > c.limit) throw new Error(c.file + ' 超过容量，未写入');
    if (existing(root, c.file) !== c.old) throw new Error('档案已变化，请重新测评');
    const backup = lstatSync(checkedPath(root, c.file + '.bak'), { throwIfNoEntry: false });
    if (backup && !backup.isFile()) throw new Error('备份路径不可用');
  }
  for (const c of changes) if (c.old !== null) replace(root, c.file + '.bak', c.old);
  const written: typeof changes = [];
  try {
    for (const c of changes) {
      replace(root, c.file, c.next);
      written.push(c);
    }
    save();
  } catch (err) {
    const errors: unknown[] = [err];
    for (const c of written.reverse()) {
      try {
        if (c.old === null) unlinkSync(checkedPath(root, c.file));
        else replace(root, c.file, c.old);
      } catch (e) { errors.push(e); }
    }
    if (errors.length > 1) throw new AggregateError(errors, '回滚异常，请检查 .bak');
    throw err;
  }
}

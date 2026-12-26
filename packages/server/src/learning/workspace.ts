import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Lesson, StudyContext } from './types.js';

const documents = ['README.md', 'LEARNING_STATE.md', '春招四周学习路线.md', 'STUDY_LOG.md'];
const maxText = 256 * 1024;
export const maxLog = 8 * 1024 * 1024;
const legacy = new Set(['CURRICULUM.md', 'STATE.md', 'TESTS.md', 'DAILY_LOG.md']);
const allowedPart = (s: string) => !!s && !s.startsWith('.') && s !== '__pycache__' && !legacy.has(s)
  && !/[\\/\x00-\x1f]/.test(s);

export function studyRoot(directory: string) {
  const base = process.env.LEARN_WORKSPACE_ROOT;
  if (!base || !path.isAbsolute(base)) throw new Error('请在 Hub 配置绝对路径 LEARN_WORKSPACE_ROOT');
  if (!path.isAbsolute(directory) || directory.split(path.sep).includes('..')) throw new Error('仅支持 Hub 本地绝对路径');
  const root = realpathSync(base);
  const relative = path.relative(path.resolve(base), path.resolve(directory));
  const result = relative ? checkedPath(root, relative) : root;
  if (!lstatSync(result).isDirectory()) throw new Error('学习目录不存在');
  return result;
}

// Check every component, including symlinks that happen to point back inside.
export function checkedPath(root: string, relative: string) {
  const parts = relative.split('/');
  const target = path.resolve(root, relative);
  if (path.isAbsolute(relative) || !parts.every(allowedPart) || !target.startsWith(root + path.sep)) {
    throw new Error('禁止越界或访问受保护路径');
  }
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink > 1)) throw new Error('禁止链接路径');
  }
  return target;
}

export function readWorkspaceFile(root: string, name: string, preview = false): string {
  if (!(documents.includes(name) || /^STUDY_PLAN_WEEK[1-4]\.md$/.test(name)
    || /^week[1-4]\/.+\.(?:py|csv|txt|json)$/.test(name))) throw new Error('文件不在学习白名单');
  const target = checkedPath(root, name);
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > (name === 'STUDY_LOG.md' ? maxLog : maxText)) {
      throw new Error('非普通文件或超过大小限制');
    }
    const buf = Buffer.alloc(preview ? Math.min(stat.size, 24 * 1024) : stat.size);
    let pos = 0;
    while (pos < buf.length) {
      const n = readSync(fd, buf, pos, buf.length - pos, pos);
      if (!n) throw new Error('文件读取中断');
      pos += n;
    }
    if (buf.includes(0)) throw new Error('二进制文件');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf, { stream: stat.size > buf.length });
  } finally { closeSync(fd); }
}

function scanTree(root: string, warnings: string[]) {
  const tree: string[] = [];
  let remaining = 600;
  function visit(dir: string, depth: number) {
    const handle = opendirSync(dir ? checkedPath(root, dir) : root);
    try {
      while (remaining > 0) {
        const entry = handle.readSync();
        if (!entry) break;
        remaining--;
        if (!allowedPart(entry.name) || entry.isSymbolicLink()) continue;
        const name = dir ? dir + '/' + entry.name : entry.name;
        if (entry.isDirectory() && depth < 6 && (dir || /^week[1-4]$/.test(name))) {
          tree.push(name + '/');
          visit(name, depth + 1);
        } else if (entry.isFile() && (dir ? /\.(?:py|csv|txt|json)$/ : /\.md$/).test(name)) tree.push(name);
      }
    } finally { handle.closeSync(); }
  }
  try { visit('', 0); } catch { warnings.push('部分子目录不可读'); }
  if (!remaining) warnings.push('目录摘要已截断');
  return tree.sort();
}

const clean = (s: string) => s.trim().replace(/^(?:[-*+] |\d+[.)、]\s*|#+\s*)/, '').replace(/\*\*/g, '').trim();
const lines = (s: string) => s.split(/\r?\n/).map(clean).filter(Boolean);
const chinese = (s: string) => Number(s) || '零一二三四五六七'.indexOf(s);
const weekPattern = /(?:第\s*(?=[1-4一二三四]\s*周)|week\s*)([1-4一二三四])(?!\d)/i;
const dayPattern = /(?:\bD(?:ay)?\s*0?(\d{1,2})(?!\d)|第\s*([\d一二三四五六七]+)\s*天)/i;

export function parseRoute(text: string): StudyContext['route'] {
  const route: StudyContext['route'] = [];
  let week = 1;
  let current: StudyContext['route'][number] | undefined;
  for (const line of lines(text)) {
    const wm = line.match(weekPattern);
    if (wm) { week = chinese(wm[1]); current = undefined; }
    const dm = line.match(dayPattern);
    if (dm && !/D\d+\s*[-~–—至]\s*D?\d+/i.test(line)) {
      let day = chinese(dm[1] ?? dm[2]);
      if (day <= 7 && week > 1) day += 7 * (week - 1);
      if (!(day >= 1 && day <= 28)) continue;
      current = { week: Math.ceil(day / 7), day, tasks: [] };
      route.push(current);
      const task = line.slice(dm.index! + dm[0].length).replace(/^[\s:：|、-]+|\s*\|$/g, '');
      if (task) current.tasks.push(task);
    } else if (current && !wm && !/^\|[-:| ]+\|$/.test(line)) current.tasks.push(line);
  }
  return route;
}

export function parseLessons(text: string): Lesson[] {
  const headings = [...text.matchAll(/^#{1,3}[ \t]*(?:Day[ \t]*|D|第[ \t]*)(\d{1,2})(?!\d)[^\r\n]*/gim)];
  return headings.map((match, index) => {
    const raw = text.slice(match.index, headings[index + 1]?.index).trim();
    const lesson: Lesson = { day: Number(match[1]), title: clean(match[0]), raw,
      concepts: [], examples: [], practice: [], acceptance: [], rubric: [] };
    let key: 'concepts' | 'examples' | 'practice' | 'acceptance' | 'rubric' = 'concepts';
    let code = false;
    for (const source of raw.split(/\r?\n/).slice(1)) {
      if (/^\s*(?:```|~~~)/.test(source)) { code = !code; continue; }
      if (code) { lesson.examples.push(source); continue; }
      let line = clean(source);
      const tag = line.match(/^(自己做|独立练习|练习|验收(?:标准)?|评分(?:标准)?|示例|例子|知识点|原理|讲解)(?=[\s:：（(]|$)/);
      if (tag) {
        key = /自己做|练习/.test(tag[1]) ? 'practice' : /^验收/.test(tag[1]) ? 'acceptance'
          : /^评分/.test(tag[1]) ? 'rubric' : /示例|例子/.test(tag[1]) ? 'examples' : 'concepts';
        line = line.slice(tag[0].length).replace(/^[\s:：]+/, '');
      } else if (/^#{2,}/.test(source)) key = 'concepts';
      if (line) lesson[key].push(line);
    }
    return lesson;
  });
}

function field(text: string, names: string) {
  const result: string[] = [];
  let capture = false;
  const label = new RegExp('^(?:' + names + ')(?:[：:]\\s*(.*)|$)');
  for (const line of text.split(/\r?\n/)) {
    const value = clean(line);
    const found = value.match(label);
    if (found) {
      capture = !found[1];
      if (found[1]) result.push(found[1]);
    } else if (/^\s*#/.test(line) || /^[^:：]{1,12}[:：]/.test(value)) capture = false;
    else if (capture && value) result.push(value);
  }
  return result;
}

export function scanWorkspace(root: string): StudyContext {
  const warnings: string[] = [];
  const read = (name: string) => {
    try { return readWorkspaceFile(root, name, name === 'STUDY_LOG.md').replace(/^\uFEFF/, ''); }
    catch { warnings.push(name + ' 缺失、过大或不可读'); return ''; }
  };
  const [readme, state, roadmap, log] = documents.map(read);
  const recentLog = log.slice(0, 6000);
  // A saved action supersedes the learner's older summary. Next-step dates
  // are only a fallback when no current position is present.
  const action = field(state, '当前行动');
  const position = [...action, ...field(state, '当前进度|当前小步|当前位置|当前周|当前天')].join(' ');
  const current = state.split(/^#+\s*(?:历史|旧课|已完成)/m)[0];
  const latest = recentLog.split(/^##\s+/m)[1] || recentLog;
  const lastAction = field(latest, '下次第一步').join(' ') || latest;
  const weekHit = position.match(weekPattern) ?? current.match(weekPattern) ?? lastAction.match(weekPattern);
  const dayHit = position.match(dayPattern) ?? current.match(dayPattern) ?? lastAction.match(dayPattern);
  let day = dayHit ? chinese(dayHit[1] ?? dayHit[2]) : 1;
  if (day <= 7 && weekHit) day += (chinese(weekHit[1]) - 1) * 7;
  if (day < 1 || day > 28) day = 1;
  const week = Math.ceil(day / 7);
  if (!dayHit) warnings.push('未识别当前天数，暂用本周第 1 天');
  const route = parseRoute(roadmap);
  const plan = 'STUDY_PLAN_WEEK' + week + '.md';
  const lessons = parseLessons(read(plan));
  const section = lessons.find(l => l.day === day) ?? lessons.find(l => l.day === (day - 1) % 7 + 1);
  const fallback = route.find(r => r.day === day)?.tasks ?? [];
  const lesson = section ?? { day, title: fallback[0] || 'Day ' + day, raw: fallback.join('\n'), concepts: fallback,
    examples: [], practice: fallback, acceptance: [], rubric: [] };
  if (!section) warnings.push('缺少 Day ' + day + ' 讲义，按路线与进度继续');
  const sameDay = latest.match(dayPattern)?.[1] === String(day);
  const completed = [...field(state, '已完成(?:任务)?'),
    ...(sameDay ? field(latest, '独立完成(?:部分)?').flatMap(x => x.split('、')).map(x => x.replace(/^[PA]\d+ /, '')) : []),
    ...lesson.practice.filter(t => /^\[x\]/i.test(t)).map(t => t.slice(3).trim())];
  const pending = lesson.practice.filter(t => !/^\[x\]/i.test(t)).map(t => t.replace(/^\[ \]\s*/, ''))
    .filter(t => !completed.includes(t));
  const score = (recentLog + '\n' + state).match(/(?:测[试评]得分|上次得分|得分|总分|评分|成绩)[^\d\r\n]{0,8}(\d{1,3})(?:\s*\/\s*100)?/);
  const boundaries = lines(readme).filter(s => /旧|历史|CURRICULUM|DAILY_LOG|TESTS\.md|\bSTATE\.md/.test(s));
  const main = lines(readme).filter(s => !boundaries.includes(s));
  return { week, day, step: action[0] || field(state, '当前小步|下一步(?:行动)?')[0] || lesson.concepts[0] || lesson.title,
    goal: field(state, '(?:当前|学习|近期)?目标').join(' '),
    preferences: [...field(state, '(?:学习者)?(?:长期要求|偏好|要求)|陪练规则'), ...field(readme, '陪练规则|学习规则')],
    completed, lastScore: score ? Number(score[1]) : null,
    difficulties: [...field(latest, '卡点(?:诊断)?|难点'), ...field(state, '(?:最近)?卡点')].slice(0, 3),
    recentLog, mainline: main.find(s => /主线|春招/.test(s)) || main[0] || '',
    boundaries, tree: scanTree(root, warnings), route, lesson, pending,
    acceptance: lesson.acceptance.filter(t => !/^\[x\]/i.test(t)).map(t => t.replace(/^\[ \]\s*/, '')), warnings };
}

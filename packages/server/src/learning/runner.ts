import { spawn } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { RunResult, TaskItem } from './types.js';
import { checkedPath, readWorkspaceFile } from './workspace.js';

// The trusted interpreter preloads the teaching subset of the standard library.
// From seccomp_load onward even native extensions cannot open paths, write files,
// exec, fork, signal other processes or connect. Only copied data is visible.
const bootstrap = String.raw`
import sys, io, resource, ctypes as ct, json, builtins, traceback, linecache
import csv, re, collections, heapq, itertools, functools, math, statistics, bisect
import random, decimal, datetime, pathlib, os, string, typing, operator, time, codecs
resource.setrlimit(resource.RLIMIT_AS, (256*1024**2,)*2)
resource.setrlimit(resource.RLIMIT_CPU, (10, 11))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
payload = json.load(sys.stdin)
source, filename = payload["source"], payload["path"]
sys.argv = [filename]
if "stdin" in payload:
    sys.stdin = io.StringIO(payload["stdin"])
linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)
def read_data(file, mode="r", *args, **kwargs):
    key = str(file)
    if key.startswith("./"):
        key = key[2:]
    if mode not in ("r", "rb", "rt") or key not in payload["data"]:
        raise PermissionError("仅允许只读练习数据")
    text = payload["data"][key]
    return io.BytesIO(text.encode()) if mode == "rb" else io.StringIO(text)
lib = ct.CDLL("libseccomp.so.2")
lib.seccomp_init.restype = ct.c_void_p
ctx = ct.c_void_p(lib.seccomp_init(0x00050001)) # EPERM by default
if not ctx:
    raise RuntimeError("seccomp_init failed")
for name in ("read write writev close fstat lseek brk mmap mremap munmap mprotect madvise "
             "rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack futex clock_gettime "
             "clock_nanosleep nanosleep gettimeofday getpid gettid getrandom exit exit_group").split():
    nr = lib.seccomp_syscall_resolve_name(name.encode())
    if nr >= 0 and lib.seccomp_rule_add(ctx, 0x7fff0000, nr, 0) != 0:
        raise RuntimeError("seccomp rule failed")
if lib.seccomp_load(ctx) != 0:
    raise RuntimeError("seccomp_load failed")
builtins.open = io.open = read_data
namespace = {"__name__": "__main__", "__file__": filename}
exec(compile(source, filename, "exec"), namespace)
if payload.get("fn"):
    fn = namespace[payload["fn"]]
    print("OVIS_CASES=" + json.dumps([fn(x) for x in payload["inputs"]], separators=(",", ":")))
`;

function python(root?: string) {
  const trusted = ['/usr/bin/python3', '/usr/local/bin/python3'].filter(existsSync);
  if (!trusted.length) throw new Error('Hub 缺少 python3，未运行');
  if (!root) return trusted[0];
  const virtual = path.join(root, 'week1', '.venv', 'bin', 'python');
  // A workspace can supply an arbitrary binary or pyvenv.cfg. Resolve the
  // symlink to the trusted binary and run without site startup hooks.
  let dir = root;
  for (const name of ['week1', '.venv', 'bin']) {
    dir = path.join(dir, name);
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (!entry) break;
    if (!entry.isDirectory()) throw new Error('虚拟环境路径不安全');
  }
  if (existsSync(virtual)) {
    const actual = realpathSync(virtual);
    if (!trusted.some(p => realpathSync(p) === actual)) throw new Error('虚拟环境解释器未经信任');
    return actual;
  }
  return trusted[0];
}

export function runProcess(executable: string, args: string[], cwd: string, input: string, name: string,
  signal: AbortSignal, timeoutMs = 10_000): Promise<RunResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env: { LANG: 'C.UTF-8' }, shell: false, stdio: 'pipe' });
    const output: Buffer[][] = [[], []];
    let bytes = 0;
    let issue = '';
    const stop = () => { child.kill('SIGKILL'); };
    const timer = setTimeout(() => { issue = '运行超时'; stop(); }, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    for (const [i, stream] of [child.stdout, child.stderr].entries()) {
      stream.on('data', (data: Buffer) => {
        if (issue) return;
        bytes += data.length;
        if (bytes > 32_768) { issue = '输出超过 32 KiB'; stop(); }
        else output[i].push(data);
      });
    }
    child.stdin.on('error', () => {}); // A failing interpreter may close stdin early.
    child.stdin.end(input);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      const [stdout, stderr] = output.map(chunks => Buffer.concat(chunks).toString());
      resolve({ path: name, stdout, stderr: issue || stderr || (code === null ? '进程被终止' : ''),
        exit_code: issue ? null : code, timedOut: issue === '运行超时' });
    });
  });
}

export async function runLearnerCode(root: string, name: string, tree: string[], signal: AbortSignal,
  task?: TaskItem, timeoutMs = 10_000) {
  if (!/^week[1-4]\/.+\.py$/.test(name)) throw new Error('请提供 week 目录下的 .py 路径');
  const source = readWorkspaceFile(root, name);
  const week = name.split('/')[0];
  return executeSnapshot(root, name, source, week, checkedPath(root, week), tree, signal, task, timeoutMs);
}

// Editor input is never written into the course or interpreted as a path.
export function runInlineCode(root: string, source: string, week: number, tree: string[], signal: AbortSignal,
  task?: TaskItem) {
  if (!Number.isInteger(week) || week < 1 || week > 4) throw new Error('无效的课程周次');
  if (!source.trim() || source.length > 16000 || source.includes('\0')) throw new Error('请输入 1 至 16000 字符的代码');
  return executeSnapshot(root, '练习.py', source, 'week' + week, root, tree, signal, task);
}

// Agent exercises use the Hub sandbox without resolving any device path.
export function runPythonAnswer(source: string, stdin: string, signal: AbortSignal) {
  return executeSnapshot(undefined, 'main.py', source, '', '/', [], signal, undefined, 10_000, stdin);
}

async function executeSnapshot(root: string | undefined, name: string, source: string, week: string, cwd: string,
  tree: string[], signal: AbortSignal, task?: TaskItem, timeoutMs = 10_000, stdin?: string) {
  if (/\b(?:unlink|rmdir|rmtree|os\.remove|system|popen|subprocess|ctypes|exec|eval|mkfs|formatdisk|truncate|fork|kill|socket)\b/i.test(source)) {
    throw new Error('拦截危险操作，请使用只读练习脚本');
  }
  const data: Record<string, string> = {};
  let bytes = 0;
  if (root) for (const file of tree.filter(f => f.startsWith(week + '/') && /\.(csv|txt|json)$/.test(f)).slice(0, 12)) {
    try {
      const text = readWorkspaceFile(root, file);
      bytes += Buffer.byteLength(text);
      if (bytes > 512 * 1024) break;
      data[file.slice(week.length + 1)] = text;
    } catch { /* inaccessible or oversized exercise data stays unavailable */ }
  }
  const input = JSON.stringify({ source, path: name, data, stdin, fn: task?.fn, inputs: task?.cases?.map(c => c.input) });
  const result = await runProcess(python(root), ['-I', '-S', '-B', '-u', '-X', 'utf8', '-c', bootstrap],
    cwd, input, name, signal, timeoutMs);
  return { source, result };
}

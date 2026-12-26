import type { ChatMessageRecord } from '@agenthub/shared';

export const PYTHON_EXERCISE_REQUEST =
  '请根据当前学习内容出一道 Python 3 编程题。首行写【Python 练习】，给出题意、输入输出和样例，不给答案。使用标准输入和 print，不依赖文件和第三方包。';

// Keep drafts usable in private windows and when sessionStorage is full or
// blocked by the browser. The map only lives for this page and never leaves
// the current tab.
const memory = new Map<string, string>();

function readSession(key: string) {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string) {
  try {
    if (typeof window !== 'undefined') window.sessionStorage.setItem(key, value);
  } catch {
    // The in-memory copy below still protects the active panel.
  }
}

export function readPythonDraft(key: string, fallback = '') {
  const stored = readSession(key);
  if (stored !== null) {
    memory.set(key, stored);
    return stored;
  }
  return memory.get(key) ?? fallback;
}

export function writePythonDraft(key: string, value: string) {
  memory.set(key, value);
  writeSession(key, value);
}

export function listPythonQuestions(messages: ChatMessageRecord[]) {
  return messages.filter((message, index) => {
    if (message.role !== 'assistant' || message.status !== 'done') return false;
    return message.content.trimStart().startsWith('【Python 练习】') ||
      (messages[index - 1]?.role === 'user' && messages[index - 1]?.content === PYTHON_EXERCISE_REQUEST);
  });
}

export function questionPosition(questions: ChatMessageRecord[], selectedId: string) {
  if (selectedId === 'free' || !questions.length) return -1;
  const selected = selectedId ? questions.findIndex(question => question.id === selectedId) : -1;
  return selected >= 0 ? selected : questions.length - 1;
}

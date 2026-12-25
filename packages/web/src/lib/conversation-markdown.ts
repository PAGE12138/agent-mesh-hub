import type { ConversationRecord } from '@agenthub/shared';
import { api } from '../api';

export async function conversationMarkdown(chat: ConversationRecord, device: string) {
  const header = [
    `# ${chat.title}`, '',
    `- 设备：${device}`,
    `- Agent：${chat.agent}${chat.model ? ` (${chat.model})` : ''}`,
    `- 目录：${chat.cwd}`, '', '---', '',
  ].join('\n');
  const pages: string[] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  for (;;) {
    const result = await api.getChatMessages(chat.id, { limit: 120, before });
    if (!result.messages.length) throw new Error('对话已变化，请重试');
    const lines: string[] = [];
    for (const message of result.messages) {
      if (seen.has(message.id)) throw new Error('对话已变化，请重试');
      seen.add(message.id);
      const who = message.role === 'user' ? 'User' : `Assistant (${message.agent})`;
      lines.push(`### ${who}`, '', message.content, '');
    }
    pages.push(lines.join('\n'));
    if (!result.hasMore) break;
    if (result.nextBefore !== result.messages[0].id) throw new Error('历史消息分页异常');
    before = result.nextBefore;
  }
  return [header, ...pages.reverse()].join('\n');
}

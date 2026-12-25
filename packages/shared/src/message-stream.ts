import type { ChatMessageRecord } from './index.js';

type Delta = Omit<ChatMessageRecord, 'content' | 'steps'> & {
  offset: number;
  append: string;
  steps?: ChatMessageRecord['steps'];
};

// Both caches belong to one ordered SSE connection. Keep the first and
// terminal frames self-contained, and periodically refresh the baseline.
function remember<T>(cache: Map<string, T>, id: string, value: T) {
  cache.delete(id);
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  cache.set(id, value);
}

export function createMessageEncoder() {
  const cache = new Map<string, { content: string; steps: string; count: number }>();
  return (message: ChatMessageRecord): ChatMessageRecord | Delta => {
    const { id, content, steps, ...rest } = message;
    if (message.status !== 'streaming') {
      cache.delete(id);
      return message;
    }
    const previous = cache.get(id);
    const serialized = JSON.stringify(steps);
    if (!previous || previous.count >= 31 || !content.startsWith(previous.content)) {
      remember(cache, id, { content, steps: serialized, count: 0 });
      return message;
    }
    remember(cache, id, { content, steps: serialized, count: previous.count + 1 });
    const offset = previous.content.length;
    return { ...rest, id, offset, append: content.slice(offset), ...(serialized === previous.steps ? {} : { steps }) };
  };
}

export function createMessageDecoder() {
  const cache = new Map<string, ChatMessageRecord>();
  return (frame: ChatMessageRecord | Delta): ChatMessageRecord | null => {
    let message: ChatMessageRecord;
    if ('offset' in frame) {
      const { offset, append, ...rest } = frame;
      const previous = cache.get(frame.id);
      if (!previous || previous.content.length !== offset) {
        cache.delete(frame.id);
        return null;
      }
      message = { ...rest, content: previous.content + append, steps: frame.steps ?? previous.steps };
    } else {
      message = frame;
    }
    if (message.status === 'streaming') remember(cache, message.id, message);
    else cache.delete(message.id);
    return message;
  };
}

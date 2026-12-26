import type { ChatMessageRecord, ChatStep, DelegationRecord } from './index.js';

type StreamRecord = ChatMessageRecord | DelegationRecord;
type Delta<T, K extends keyof T> = Omit<T, K | 'steps'> & {
  id: string;
  offset: number;
  append: string;
  steps?: ChatStep[];
};

// Each stream type has its own bounded cache per ordered SSE connection.
// Keep the first and terminal frames self-contained and refresh every 32 frames.
function remember<T>(cache: Map<string, T>, id: string, value: T) {
  cache.delete(id);
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  cache.set(id, value);
}

function createEncoder<T extends StreamRecord & Record<K, string>, K extends string>(field: K, active: T['status']) {
  const cache = new Map<string, { content: string; steps: string; count: number }>();
  return (message: T): T | Delta<T, K> => {
    const { id } = message;
    if (message.status !== active) {
      cache.delete(id);
      return message;
    }
    const { [field]: content, steps, ...rest } = message;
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

function createDecoder<T extends StreamRecord & Record<K, string>, K extends string>(field: K, active: T['status']) {
  const cache = new Map<string, T>();
  return (frame: T | Delta<T, K>): T | null => {
    let message: T;
    if ('offset' in frame) {
      const { offset, append, ...rest } = frame;
      const previous = cache.get(frame.id);
      if (!previous || previous[field].length !== offset) {
        cache.delete(frame.id);
        return null;
      }
      // Rebuild only the two omitted fields. Optional metadata (e.g. usage)
      // belongs to this frame and must not leak from a prior snapshot.
      message = { ...rest, [field]: previous[field] + append, steps: frame.steps ?? previous.steps } as unknown as T;
    } else {
      message = frame;
    }
    if (message.status === active) remember(cache, message.id, message);
    else cache.delete(message.id);
    return message;
  };
}

export const createMessageEncoder = () => createEncoder<ChatMessageRecord, 'content'>('content', 'streaming');
export const createMessageDecoder = () => createDecoder<ChatMessageRecord, 'content'>('content', 'streaming');
export const createDelegationEncoder = () => createEncoder<DelegationRecord, 'resultText'>('resultText', 'running');
export const createDelegationDecoder = () => createDecoder<DelegationRecord, 'resultText'>('resultText', 'running');

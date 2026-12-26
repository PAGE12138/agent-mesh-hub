import type { ChatMessageRecord, ConversationRecord, DelegationRecord, NodeCapacity } from '@agenthub/shared';
import { applyChatBatch, useAppStore, type ChatEventBatch } from '../store';

function emptyBatch(): ChatEventBatch {
  return { capacities: new Map(), conversations: new Map(), messages: new Map(), delegations: new Map() };
}

// One buffer per ordered SSE connection. Decode every delta before coalescing.
export function createChatEventBuffer() {
  let pending = emptyBatch();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = emptyBatch();
  }

  function flush() {
    const batch = pending;
    reset();
    applyChatBatch(batch);
  }

  function schedule() {
    timer ??= setTimeout(flush, 32);
  }

  return {
    reset,
    flush,
    capacity(frame: NodeCapacity) {
      pending.capacities.set(frame.nodeId, frame);
      schedule();
    },
    conversation(update: ConversationRecord) {
      const state = useAppStore.getState();
      const before = state.conversations.find(c => c.id === update.id);
      pending.conversations.set(update.id, { before, update });
      if (update.id === state.activeChatId) flush();
      else schedule();
    },
    delegation(update: DelegationRecord) {
      const previous = pending.delegations.get(update.id);
      if (previous && previous.status !== 'running' && update.status === 'running') return;
      pending.delegations.set(update.id, update);
      schedule();
    },
    message(update: ChatMessageRecord) {
      const { id, conversationId, status } = update;
      const previous = pending.messages.get(id);
      // Retain the busy transition of a short reply for unread tracking.
      // Neither a late chunk nor a second terminal frame can restart it.
      const endKey = id + ':end';
      if (status === 'streaming' && (pending.messages.has(endKey) || (previous && previous.status !== 'streaming'))) return;
      pending.messages.set(status !== 'streaming' && previous?.status === 'streaming' ? endKey : id, update);

      const state = useAppStore.getState();
      const foreground = state.activeChatId === conversationId || state.queuedByChat[conversationId]?.length;
      // The first assistant frame must mark the chat busy before another
      // tab removes its queue head. Include the preceding user message.
      if (foreground && update.role === 'assistant' && (status !== 'streaming' || !state.runningChatIds[conversationId])) {
        flush();
      } else schedule();
    },
  };
}

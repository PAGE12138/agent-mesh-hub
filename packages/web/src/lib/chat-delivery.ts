import type { PastedTextBlock } from '@agenthub/shared';
import { api } from '../api';
import { syncQueues, useAppStore, type ChatDraft, type QueuedMessage } from '../store';

export function composeOutgoingContent(text: string, blocks?: PastedTextBlock[], agent?: string) {
  const parts = (blocks ?? []).map(block => block.text).filter(Boolean);
  const typed = text.trim().replace(/^\/goal\s+/i, 'Goal: ');
  if (agent === 'codex' && /^\/parallel\s/i.test(typed)) parts.unshift(typed);
  else if (typed) parts.push(typed);
  return parts.join('\n\n');
}

// Only the tab that owns the POST knows it is in flight. A reload must
// retain the original ID and payload, without restarting delivery.
async function sendItem(chatId: string, item: QueuedMessage, draft?: ChatDraft) {
  const { id, content, pastedBlocks, nodeId, agent, model, cwd, reasoningEffort, attachments, mentions } = item;
  const state = useAppStore.getState();
  if (state.sendingByChat[chatId]) return false;
  useAppStore.setState({ sendingByChat: { ...state.sendingByChat, [chatId]: id } });
  if (!item.awaitingConfirmation) state.enqueueMessage(chatId, { ...item, awaitingConfirmation: true });
  try {
    const turn = await api.sendMessage(chatId, {
      requestId: id, content: composeOutgoingContent(content, pastedBlocks, agent), learning: !!item.learning,
      nodeId, agent, model, cwd, reasoningEffort, attachments, mentions,
    });
    if (useAppStore.getState().sendingByChat[chatId] !== id) return false;
    state.acceptSentTurn(turn);
    state.removeQueuedMessage(chatId, id);
    return true;
  } catch (err) {
    const { status, data } = err as { status?: number; data?: { code?: string } };
    // A competing tab can start a turn before its first SSE frame reaches us.
    // Only a confirmed live turn can wake this queue automatically.
    const busy = status === 409 && data?.code === 'CHAT_BUSY';
    if (busy) {
      const current = syncQueues();
      if (current.activeChatId === chatId && !current.runningChatIds[chatId] &&
          current.queuedByChat[chatId]?.[0]?.id === id) await current.setActiveChatId(chatId);
    }
    const current = syncQueues();
    if (current.sendingByChat[chatId] !== id ||
        !current.queuedByChat[chatId]?.some(entry => entry.id === id && entry.awaitingConfirmation)) return false;

    if (status === 400 || status === 403 || status === 404 || status === 409 || status === 413) {
      const queued = { ...item, awaitingConfirmation: undefined };
      if (busy && current.runningChatIds[chatId]) {
        current.enqueueMessage(chatId, queued);
      } else if (draft && current.queuedByChat[chatId].length === 1 &&
                 !current.draftsByChat[chatId] && !current.uploadsByChat[chatId]) {
        current.setChatDraft(chatId, draft);
        current.removeQueuedMessage(chatId, id);
        current.showToast(`发送失败，已恢复草稿 · ${(err as Error).message}`);
      } else {
        current.setQueuePaused(chatId, true);
        current.enqueueMessage(chatId, queued);
        current.showToast(`已暂停队列 · ${(err as Error).message}`);
      }
    } else {
      current.showToast('未收到发送确认，请核对后重试原消息');
    }
    return false;
  } finally {
    const sending = useAppStore.getState().sendingByChat;
    if (sending[chatId] === id) {
      const { [chatId]: _done, ...rest } = sending;
      useAppStore.setState({ sendingByChat: rest });
    }
  }
}

export function submitChatMessage(chatId: string, item: QueuedMessage, draftKey: string, draft: ChatDraft) {
  const state = syncQueues();
  const queue = state.queuedByChat[chatId];
  const busy = state.runningChatIds[chatId] || state.waitingChats[chatId] || state.sendingByChat[chatId];
  // A new send never resumes a stopped queue or overtakes an unconfirmed head.
  if (!queue?.length && state.queuePausedByChat[chatId]) state.setQueuePaused(chatId, false);
  let delivery: Promise<boolean> | undefined;
  if (busy || queue?.length) {
    state.enqueueMessage(chatId, item);
    state.showToast('已加入发送队列');
  } else {
    delivery = sendItem(chatId, item, draft);
  }
  if (useAppStore.getState().draftsByChat[draftKey] === draft) state.clearChatDraft(draftKey);
  return delivery;
}

export function dispatchQueueHead(chatId: string, id: string, retry = false) {
  const dispatch = async () => {
    const state = syncQueues();
    const head = state.queuedByChat[chatId]?.[0];
    if (head?.id !== id || !!head.awaitingConfirmation !== retry || (!retry && state.queuePausedByChat[chatId]) ||
        state.activeChatId !== chatId || state.runningChatIds[chatId] || state.waitingChats[chatId] ||
        !state.sseConnected || state.loadingChat || state.loadFailed) return false;
    return sendItem(chatId, head);
  };
  // Plain HTTP may lack Web Locks. The Hub also deduplicates by request ID.
  return navigator.locks ? navigator.locks.request('ovis:queue:' + chatId, dispatch) : dispatch();
}

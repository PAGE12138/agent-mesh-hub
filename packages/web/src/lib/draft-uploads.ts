import { api } from '../api';
import { MAX_ATTACHMENTS, useAppStore } from '../store';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

// The queue includes the in-flight file. Reserve slots synchronously across
// picker, paste and drop events, then drain each draft independently in order.
export async function uploadDraftFiles(key: string, files: File[]) {
  const { draftsByChat, uploadsByChat, showToast } = useAppStore.getState();
  const pending = uploadsByChat[key] ?? [];
  const room = MAX_ATTACHMENTS - (draftsByChat[key]?.attachments.length ?? 0) - pending.length;
  const batch: File[] = [];
  for (const file of files) {
    if (batch.length >= room) {
      showToast(`单条消息最多附带 ${MAX_ATTACHMENTS} 个附件`);
      break;
    }
    if (file.size > MAX_UPLOAD_BYTES) showToast(`文件 ${file.name} 超过 50 MB 限制`);
    else if (!file.size) showToast(`文件 ${file.name} 为空文件`);
    else batch.push(file);
  }
  if (!batch.length) return;
  useAppStore.setState({ uploadsByChat: { ...uploadsByChat, [key]: [...pending, ...batch] } });
  if (pending.length) return;

  while (true) {
    const file = useAppStore.getState().uploadsByChat[key]?.[0];
    if (!file) return;
    try {
      const { attachment } = await api.uploadFile(file);
      const state = useAppStore.getState();
      // Deleting the chat drops the queue, including any late HTTP response.
      if (state.uploadsByChat[key]?.[0] !== file) return;
      state.setChatDraft(key, draft => ({ ...draft, attachments: [...draft.attachments, attachment] }));
    } catch (err) {
      showToast(`${file.name} 上传失败 · ${err instanceof Error ? err.message : String(err)}`);
    }
    const queues = useAppStore.getState().uploadsByChat;
    if (queues[key]?.[0] !== file) return;
    const { [key]: current, ...rest } = queues;
    useAppStore.setState({ uploadsByChat: current.length > 1 ? { ...rest, [key]: current.slice(1) } : rest });
  }
}

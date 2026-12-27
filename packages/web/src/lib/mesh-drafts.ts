import type { MeshAttempt, MeshDraft, MeshSettings } from './mesh';

const prefix = 'ovis_mesh_draft:';

function readSettings(value: MeshSettings) {
  return {
    ...(typeof value.model === 'string' && { model: value.model }),
    ...(typeof value.reasoningEffort === 'string' && { reasoningEffort: value.reasoningEffort }),
  };
}

function readAttempt(value?: MeshAttempt): MeshAttempt | undefined {
  if (!value) return;
  const { requestId, prompt, notifyPrimary } = value;
  if (typeof requestId === 'string' && requestId && typeof prompt === 'string' && prompt.trim() &&
      typeof notifyPrimary === 'boolean') return { requestId, prompt, notifyPrimary, ...readSettings(value) };
}

export function readMeshDraft(chatId: string): MeshDraft | undefined {
  try {
    const raw = sessionStorage.getItem(prefix + chatId);
    if (!raw) return;
    const value = JSON.parse(raw) as MeshDraft;
    const peers: MeshDraft['peers'] = {};
    for (const [key, peer] of Object.entries(value.peers)) {
      if (!key.includes(':') || typeof peer?.text !== 'string') continue;
      // Reload loses the HTTP response. Never automatically resubmit or
      // leave the send button waiting forever for the original page.
      const pending = readAttempt(peer.pending);
      const retry = readAttempt(peer.retry);
      peers[key] = { text: peer.text, sending: false, ...(pending && { pending }), ...(retry && { retry }),
        ...(peer.settings && { settings: readSettings(peer.settings) }),
        ...(typeof peer.notify === 'boolean' && { notify: peer.notify }) };
    }
    return {
      peers,
      target: typeof value.target === 'string' ? value.target : undefined,
      notify: typeof value.notify === 'boolean' ? value.notify : undefined,
    };
  } catch {
    return undefined;
  }
}

export function saveMeshDraft(chatId: string, draft?: MeshDraft) {
  const key = prefix + chatId;
  try {
    if (draft && Object.keys(draft.peers).length) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch {
    // Keep the live copy in memory. Avoid restoring obsolete text on reload
    // if the browser ran out of room partway through editing.
    try { sessionStorage.removeItem(key); } catch {}
  }
}

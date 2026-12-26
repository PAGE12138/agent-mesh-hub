import { NOTE_CONTENT_LIMIT, type WorkspaceNote } from '@agenthub/shared';
import { createStore } from 'zustand/vanilla';
import { api } from '../api';

interface NoteState {
  notes: WorkspaceNote[];
  draft: WorkspaceNote | null;
  saving: boolean;
  locked: boolean;
  error: string;
  conflict: boolean;
}

function blankNote(): WorkspaceNote {
  // Stable across retries, including on plain HTTP where randomUUID may be unavailable.
  const id = 'note-' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  return { id, title: '', content: '', version: 0, updatedAt: 0 };
}

export function hasChanges({ notes, draft }: NoteState) {
  if (!draft) return false;
  if (!draft.version) return !!(draft.title.trim() || draft.content.trim());
  const saved = notes.find(n => n.id === draft.id);
  return !saved || draft.title !== saved.title || draft.content !== saved.content;
}

export function searchNotes(notes: WorkspaceNote[], query: string) {
  const q = query.trim().toLowerCase();
  return q ? notes.filter(n => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)) : notes;
}

// Another tab can disable learning before the editor gets to flush its changes.
// Retain only the unsaved note, in this page, until the same workspace reopens.
const interruptedDrafts = new Map<string, WorkspaceNote>();

// One instance per open workspace. Only the editor subscribes to keystrokes.
export function createWorkspaceNotes(workspaceId: string) {
  const store = createStore<NoteState>(() => ({
    notes: [], draft: null, saving: false, locked: false, error: '', conflict: false,
  }));
  const { getState: read, setState: set } = store;
  let pending: Promise<boolean> | null = null;

  function suspend() {
    const state = read();
    if (!state.draft) return;
    if (hasChanges(state)) interruptedDrafts.set(workspaceId, state.draft);
    else interruptedDrafts.delete(workspaceId);
  }

  function failed(err: unknown) {
    const e = err as Error & { status?: number };
    const error = e.name === 'TimeoutError' ? '请求超时，请重试' : e.message;
    set({ error, conflict: e.status === 409 });
    return false;
  }

  async function load() {
    if (read().locked || pending) return;
    set({ locked: true, error: '' });
    try {
      const { notes } = await api.listWorkspaceNotes(workspaceId);
      const current = read().draft;
      const interrupted = current ? undefined : interruptedDrafts.get(workspaceId);
      const saved = notes.find(n => n.id === (current ?? interrupted)?.id);
      // An in-flight save may already have committed. Use its new version if it did.
      const resume = interrupted && (interrupted.title !== saved?.title || interrupted.content !== saved?.content);
      set({ notes, draft: resume ? interrupted : saved ?? notes[0] ?? blankNote(), conflict: false });
    } catch (err) {
      failed(err);
    } finally {
      set({ locked: false });
    }
  }

  function edit(change: Partial<Pick<WorkspaceNote, 'title' | 'content'>>) {
    const { draft, locked, conflict } = read();
    if (draft && !locked) set({ draft: { ...draft, ...change }, error: conflict ? read().error : '' });
  }

  function save(): Promise<boolean> {
    if (pending) return pending;
    const state = read();
    const { draft } = state;
    if (!draft || !hasChanges(state)) return Promise.resolve(true);
    if (state.conflict) return Promise.resolve(false);
    if (draft.content.length > NOTE_CONTENT_LIMIT) {
      set({ error: `正文不能超过 ${NOTE_CONTENT_LIMIT.toLocaleString()} 字` });
      return Promise.resolve(false);
    }
    if (!draft.title.trim() && !draft.content.trim()) {
      set({ error: '标题和正文不能同时为空' });
      return Promise.resolve(false);
    }
    set({ saving: true, error: '' });
    pending = api.saveWorkspaceNote(workspaceId, draft).then(({ note }) => {
      // The editor stays writable during autosave. Advance its version without
      // replacing anything typed after the request was sent.
      set(({ notes, draft: current }) => ({
        notes: [note, ...notes.filter(n => n.id !== note.id)],
        draft: !current || current === draft ? note : { ...current, version: note.version, updatedAt: note.updatedAt },
      }));
      return true;
    }).catch(failed).finally(() => {
      pending = null;
      set({ saving: false });
    });
    return pending;
  }

  // Lock input only while leaving. Drain an older autosave, then write any
  // newer edits against the version it returned, before switching or closing.
  async function flush() {
    if (read().locked) return false;
    set({ locked: true });
    try {
      if (pending && !await pending) return false;
      return await save();
    } finally {
      set({ locked: false });
    }
  }

  async function select(id?: string) {
    if (!await flush()) return false;
    const draft = read().notes.find(n => n.id === id) ?? blankNote();
    set({ draft, error: '', conflict: false });
    return true;
  }

  async function saveCopy() {
    const { draft, locked, conflict } = read();
    if (!draft || locked || !conflict) return;
    set({ draft: { ...blankNote(), title: draft.title, content: draft.content }, conflict: false, error: '' });
    // Refresh the original as well, including when another tab removed it.
    if (await save() && !hasChanges(read())) await load();
  }

  function discard() {
    const { draft, notes, conflict, locked } = read();
    if (!draft || locked || pending) return;
    // Discard must also work while the Hub is unreachable.
    set({ draft: notes.find(n => n.id === draft.id) ?? blankNote(), error: '', conflict: false });
    if (conflict) void load();
  }

  async function remove() {
    const { draft, locked } = read();
    if (!draft?.version || locked || pending) return;
    set({ locked: true, error: '' });
    try {
      await api.deleteWorkspaceNote(workspaceId, draft);
      const notes = read().notes.filter(n => n.id !== draft.id);
      set({ notes, draft: notes[0] ?? blankNote(), conflict: false });
    } catch (err) {
      failed(err);
    } finally {
      set({ locked: false });
    }
  }

  return { store, load, edit, save, flush, select, saveCopy, discard, remove, suspend };
}

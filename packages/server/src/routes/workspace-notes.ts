import { NOTE_CONTENT_LIMIT, NOTE_TITLE_LIMIT } from '@agenthub/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { HubStore } from '../db/store.js';

const noteInput = z.object({
  title: z.string().max(NOTE_TITLE_LIMIT).regex(/^[^\r\n\0]*$/),
  content: z.string().max(NOTE_CONTENT_LIMIT).regex(/^[^\0]*$/),
  version: z.number().int().nonnegative().safe(),
});
const conflict = { error: '笔记已在其他地方修改或删除' };

export function registerWorkspaceNoteRoutes(app: FastifyInstance, store: HubStore) {
  const path = '/api/workspaces/:id/notes';
  type Params = { id: string; noteId: string };

  app.get<{ Params: { id: string } }>(path, async ({ params }, reply) => {
    if (!store.getWorkspace(params.id)) return reply.code(404).send({ error: '工作区不存在' });
    return { notes: store.listWorkspaceNotes(params.id) };
  });

  app.put<{ Params: Params }>(path + '/:noteId', async ({ params: { id, noteId }, body }, reply) => {
    if (!store.getWorkspace(id)) return reply.code(404).send({ error: '工作区不存在' });
    const parsed = noteInput.safeParse(body);
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(noteId) || !parsed.success) {
      return reply.code(400).send({ error: '笔记格式或长度有误' });
    }
    if (!parsed.data.title.trim() && !parsed.data.content.trim()) {
      return reply.code(400).send({ error: '标题和正文不能同时为空' });
    }
    const note = store.saveWorkspaceNote(id, { id: noteId, ...parsed.data });
    if (!note) return reply.code(409).send(conflict);
    return { note };
  });

  app.delete<{ Params: Params; Querystring: { version?: string } }>(
    path + '/:noteId', async ({ params: { id, noteId }, query }, reply) => {
      if (!store.getWorkspace(id)) return reply.code(404).send({ error: '工作区不存在' });
      const version = Number(query.version);
      if (!Number.isSafeInteger(version) || version < 1) return reply.code(400).send({ error: '笔记版本无效' });
      if (!store.deleteWorkspaceNote(id, noteId, version)) return reply.code(409).send(conflict);
      return { ok: true };
    },
  );
}

import { lstatSync, unlinkSync } from 'node:fs';
import { opendir } from 'node:fs/promises';
import path from 'node:path';
import type { HubStore } from './db/store.js';

export async function cleanupOrphanUploads(store: HubStore, dir: string, signal?: AbortSignal) {
  const now = Date.now();
  store.expireUploadLeases(now);
  const cutoff = now - 86_400_000;
  let removed = 0;
  const batch: string[] = [];
  function sweep() {
    // No await between the reference check and deletion. A later batch may
    // acquire new message or draft references while directory reads yield.
    const expired = batch.filter(name => {
      const stat = lstatSync(path.join(dir, name), { throwIfNoEntry: false });
      return stat?.isFile() && stat.mtimeMs <= cutoff;
    });
    const referenced = store.referencedAttachmentUrls(expired.map(name => '/api/uploads/' + name));
    for (const name of expired) {
      if (referenced.has('/api/uploads/' + name)) continue;
      try {
        unlinkSync(path.join(dir, name));
        removed++;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    batch.length = 0;
  }
  const entries = await opendir(dir).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!entries) return 0;
  for await (const entry of entries) {
    if (signal?.aborted) return removed;
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    batch.push(entry.name);
    if (batch.length === 128) {
      sweep();
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
  if (batch.length && !signal?.aborted) sweep();
  return removed;
}

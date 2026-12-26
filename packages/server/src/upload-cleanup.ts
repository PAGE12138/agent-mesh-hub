import { lstatSync, unlinkSync } from 'node:fs';
import { opendir } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { HubStore } from './db/store.js';

const BATCH_SIZE = 128;
const UPLOAD_PREFIX = '/api/uploads/';

// Keep the reference check and unlink in the same turn of the event loop.
// Any message or lease added while yielding must protect the next batch.
function removeUnreferenced(store: HubStore, dir: string, names: string[], onError?: (error: unknown) => void) {
  const referenced = store.referencedAttachmentUrls(names.map(name => UPLOAD_PREFIX + name));
  let removed = 0;
  for (const name of names) {
    if (referenced.has(UPLOAD_PREFIX + name)) continue;
    try {
      unlinkSync(path.join(dir, name));
      removed++;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      if (!onError) throw error;
      onError(error);
    }
  }
  return removed;
}

export async function cleanupDetachedUploads(
  store: HubStore, dir: string, urls: Set<string>, onError: (error: unknown) => void,
) {
  const batch: string[] = [];
  for (const url of urls) {
    const name = path.basename(url);
    if (url !== UPLOAD_PREFIX + name || !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(name) || name.includes('..')) continue;
    if (batch.length === BATCH_SIZE) {
      removeUnreferenced(store, dir, batch, onError);
      batch.length = 0;
      await setImmediate();
    }
    batch.push(name);
  }
  if (batch.length) removeUnreferenced(store, dir, batch, onError);
}

export async function cleanupOrphanUploads(store: HubStore, dir: string, signal?: AbortSignal) {
  const now = Date.now();
  store.expireUploadLeases(now);
  const cutoff = now - 86_400_000;
  let removed = 0;
  const batch: string[] = [];
  function sweep() {
    const expired = batch.filter(name => {
      const stat = lstatSync(path.join(dir, name), { throwIfNoEntry: false });
      return stat?.isFile() && stat.mtimeMs <= cutoff;
    });
    removed += removeUnreferenced(store, dir, expired);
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
    if (batch.length === BATCH_SIZE) {
      sweep();
      await setImmediate();
    }
  }
  if (batch.length && !signal?.aborted) sweep();
  return removed;
}

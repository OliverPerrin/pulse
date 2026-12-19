import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { fileSignature } from './caches.mjs';

const NEWLINE = 0x0a;

/** Every .jsonl file below a directory modified at or after `since`. */
export async function listTranscripts(directory, since = 0) {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(async entry => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listTranscripts(filePath, since);
    if (!entry.name.endsWith('.jsonl')) return [];
    const stats = await fs.stat(filePath).catch(() => null);
    return stats?.isFile() && stats.mtimeMs >= since ? [filePath] : [];
  }));
  return nested.flat();
}

/** Like listTranscripts for several roots, following links and dropping duplicates. */
export async function listTranscriptsIn(directories, since) {
  const roots = await Promise.all(directories.map(directory => fs.realpath(directory).catch(() => null)));
  const files = await Promise.all([...new Set(roots.filter(Boolean))].map(root => listTranscripts(root, since)));
  return [...new Set(files.flat())];
}

/**
 * Calls `onLine` with the raw bytes of each line. Transcripts reach hundreds of
 * megabytes, and UTF-8 never emits 0x0A inside a character, so lines are split
 * before decoding. A line longer than one chunk is copied once, not per chunk.
 */
async function forEachLine(stream, onLine) {
  let pending = [];
  try {
    for await (const chunk of stream) {
      let start = 0;
      let newline = chunk.indexOf(NEWLINE);
      while (newline !== -1) {
        const tail = chunk.subarray(start, newline);
        onLine(pending.length ? Buffer.concat([...pending, tail]) : tail);
        pending = [];
        start = newline + 1;
        newline = chunk.indexOf(NEWLINE, start);
      }
      if (start < chunk.length) pending.push(chunk.subarray(start));
    }
  } finally {
    if (pending.length) onLine(Buffer.concat(pending));
  }
}

/**
 * Creates a scanner that passes each usage record in a transcript to a callback.
 *
 * Only lines containing a marker are decoded, which skips ~99% of a transcript.
 * `project` reduces a record to the fields Pulse needs; those projections are
 * cached until the file changes. Conversation text is never retained, and the
 * bounded LRU keeps long-running desktop sessions small.
 */
export function createTranscriptScanner({ stat = fs.stat, readStream = createReadStream, maxCacheBytes = 16 * 1024 * 1024, maxEntries = 1024 } = {}) {
  const entries = new Map();
  let cachedBytes = 0;

  const signatureOf = filePath => stat(filePath).then(fileSignature, () => null);
  function remove(key) {
    cachedBytes -= entries.get(key)?.bytes ?? 0;
    entries.delete(key);
  }

  /** Resolves to true when `onRecord` returned true for at least one record. */
  return async function scan(filePath, markers, onRecord, project) {
    const key = `${filePath}\0${markers.join('\0')}`;
    const signature = await signatureOf(filePath);
    const cached = entries.get(key);
    if (cached?.signature === signature) {
      entries.delete(key);
      entries.set(key, cached);
      return cached.records.filter(record => onRecord(record) === true).length > 0;
    }
    remove(key);

    const records = [];
    let bytes = 0;
    let used = false;
    let cacheable = signature !== null;
    try {
      await forEachLine(readStream(filePath, { highWaterMark: 1 << 20 }), line => {
        if (!markers.some(marker => line.includes(marker))) return;
        let record;
        try { record = project(JSON.parse(line.toString('utf8'))); } catch { return; }
        if (!record) return;
        if (cacheable) {
          bytes += Buffer.byteLength(JSON.stringify(record));
          records.push(record);
          if (bytes > maxCacheBytes) { cacheable = false; records.length = 0; }
        }
        if (onRecord(record) === true) used = true;
      });
    } catch {
      // An unreadable transcript still contributes the complete records read
      // before the failure, but is retried next time instead of cached.
      cacheable = false;
    }
    if (cacheable && signature === await signatureOf(filePath)) {
      remove(key);
      entries.set(key, { signature, records, bytes });
      cachedBytes += bytes;
      while (cachedBytes > maxCacheBytes || entries.size > maxEntries) remove(entries.keys().next().value);
    }
    return used;
  };
}

export const scanTranscript = createTranscriptScanner();

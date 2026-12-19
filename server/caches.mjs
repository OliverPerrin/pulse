import { promises as fs } from 'node:fs';

/** Identifies a file's exact contents without reading them. */
export function fileSignature(stats) {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
}

/**
 * Serves a cached value for `ttlMs`, collapses concurrent callers onto one
 * in-flight load, and keeps the last good value when a refresh throws.
 */
export function memoizeAsync(ttlMs, loader) {
  const entries = new Map();
  const read = (key = '', ...args) => {
    const entry = entries.get(key);
    if (entry?.inFlight) return entry.inFlight;
    if (entry && Date.now() - entry.at < ttlMs) return Promise.resolve(entry.value);
    const inFlight = Promise.resolve().then(() => loader(key, ...args)).then(value => {
      entries.set(key, { at: Date.now(), value });
      return value;
    }, error => {
      if (entry) entries.set(key, entry);
      else entries.delete(key);
      throw error;
    });
    entries.set(key, { ...entry, inFlight });
    return inFlight;
  };
  read.clear = () => {
    for (const [key, entry] of entries) if (!entry.inFlight) entries.delete(key);
  };
  return read;
}

/**
 * Serves the last history immediately while one refresh runs behind it. Only
 * the first load for a key is awaited.
 */
export function createSnapshotReader({ load, ttlMs = 4000, clock = Date.now }) {
  const entries = new Map();

  function refresh(key, entry) {
    entry.inFlight = Promise.resolve().then(() => load(key)).then(value => {
      if (entries.get(key) === entry) Object.assign(entry, { value, at: clock() });
      return value;
    }, error => {
      if (entries.get(key) === entry) entry.at = clock();
      throw error;
    }).finally(() => { entry.inFlight = null; });
    return entry.inFlight;
  }

  const read = async key => {
    let entry = entries.get(key);
    if (!entry) entries.set(key, entry = { at: 0, value: null, inFlight: null });
    if (!entry.value) return entry.inFlight || refresh(key, entry);
    if (clock() - entry.at >= ttlMs && !entry.inFlight) refresh(key, entry).catch(() => {});
    return { ...entry.value, refreshing: Boolean(entry.inFlight) };
  };
  read.clear = () => entries.clear();
  return read;
}

/**
 * Parses a JSON file once per version of that file. T3 Code rewrites its
 * multi-megabyte caches as usage arrives, so identity is checked on every read.
 */
export function createJsonFileReader({ stat = fs.stat, readFile = fs.readFile, maxEntries = 4 } = {}) {
  const entries = new Map();
  return async filePath => {
    let entry = null;
    const forget = () => { if (entries.get(filePath) === entry) entries.delete(filePath); };
    try {
      const signature = fileSignature(await stat(filePath));
      const cached = entries.get(filePath);
      if (cached?.signature === signature) return await cached.value;

      entry = { signature, value: readFile(filePath, 'utf8').then(JSON.parse) };
      entries.delete(filePath);
      entries.set(filePath, entry);
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value);

      const value = await entry.value;
      if (fileSignature(await stat(filePath)) !== signature) forget();
      return value;
    } catch {
      forget();
      return null;
    }
  };
}

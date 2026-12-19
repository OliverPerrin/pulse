import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createJsonFileReader, createSnapshotReader } from '../server/caches.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('first loads collapse; expired history returns immediately while one refresh runs', async () => {
  let now = 0, calls = 0, finish;
  const read = createSnapshotReader({ clock: () => now, ttlMs: 100, load: () => { calls++; return new Promise(resolve => { finish = resolve; }); } });
  const first = read('30'), second = read('30');
  await tick(); assert.equal(calls, 1);
  finish({ fetchedAt: 1, cost: 7 });
  assert.equal((await first).cost, 7); await second;
  now = 101;
  assert.deepEqual(await read('30'), { fetchedAt: 1, cost: 7, refreshing: true });
  assert.equal((await read('30')).cost, 7);
  await tick(); assert.equal(calls, 2);
  finish({ fetchedAt: 2, cost: 8 }); await tick();
  assert.deepEqual(await read('30'), { fetchedAt: 2, cost: 8, refreshing: false });
});

test('failed background refresh retains the last good history', async () => {
  let now = 0, fail = false;
  const read = createSnapshotReader({ clock: () => now, ttlMs: 100, load: async () => { if (fail) throw Error('offline'); return { fetchedAt: 7 }; } });
  await read('7'); now = 101; fail = true;
  await read('7'); await tick();
  assert.deepEqual(await read('7'), { fetchedAt: 7, refreshing: false });
});

test('configuration invalidation prevents an older in-flight snapshot from being reused', async () => {
  let finish, calls = 0;
  const read = createSnapshotReader({ load: () => { calls++; return calls === 1 ? new Promise(resolve => { finish = resolve; }) : { fetchedAt: 2 }; } });
  const old = read('30'); await tick(); read.clear();
  assert.equal((await read('30')).fetchedAt, 2);
  finish({ fetchedAt: 1 }); await old;
  assert.equal((await read('30')).fetchedAt, 2);
});

test('unchanged JSON sources share parsing across concurrent ranges and invalidate immediately', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pulse-caches-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'source.json');
  await writeFile(filePath, JSON.stringify({ tokens: 10 }));
  let reads = 0;
  const read = createJsonFileReader({ readFile: (...args) => { reads++; return readFile(...args); } });
  const values = await Promise.all([read(filePath), read(filePath), read(filePath)]);
  assert.equal(reads, 1);
  assert.deepEqual(values, [{ tokens: 10 }, { tokens: 10 }, { tokens: 10 }]);
  await writeFile(filePath, JSON.stringify({ tokens: 20 }));
  assert.deepEqual(await read(filePath), { tokens: 20 });
  assert.equal(reads, 2);
  await writeFile(filePath, '{partial');
  assert.deepEqual(await Promise.all([read(filePath), read(filePath)]), [null, null]);
  await writeFile(filePath, JSON.stringify({ tokens: 30 }));
  assert.deepEqual(await read(filePath), { tokens: 30 });
  await rm(filePath);
  assert.equal(await read(filePath), null);
});

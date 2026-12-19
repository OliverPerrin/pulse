import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { codexAccount, inOneHour, installPage, snapshot } from './dom.mjs';

installPage();
const { state } = await import('../app/state.js');
const { applyAllowances, selectRange, syncUsage } = await import('../app/sync.js');

let requests;
globalThis.fetch = url => new Promise((resolve, reject) => {
  requests.push({ url, reject, resolve: payload => resolve({ ok: true, json: async () => payload }) });
});
const settle = () => new Promise(resolve => setImmediate(resolve));
const emptySnapshot = state.snapshot;

beforeEach(() => {
  requests = [];
  Object.assign(state, { snapshot: snapshot(), range: 30, syncing: false, syncError: false });
});

test('rapid range changes discard the superseded answer and load the latest selection', async () => {
  const previous = state.snapshot;
  const first = syncUsage({ quiet: true });
  selectRange(7);
  await syncUsage({ quiet: true });
  selectRange(90);
  await syncUsage({ quiet: true });
  assert.deepEqual(requests.map(({ url }) => url), ['/api/usage?days=30'], 'requests never overlap');

  requests[0].resolve(snapshot({ summary: { totalTokens: 30 } }));
  await first;
  assert.equal(state.snapshot, previous);
  assert.equal(requests[1].url, '/api/usage?days=90');

  requests[1].resolve(snapshot({ rangeDays: 90, rangeKey: '90', summary: { totalTokens: 90 } }));
  await settle();
  assert.equal(state.snapshot.summary.totalTokens, 90);
  assert.equal(state.range, 90);
  assert.equal(state.syncing, false);
});

test('a failed range change keeps the last snapshot and selects its range again', async () => {
  const previous = state.snapshot;
  selectRange(7);
  const sync = syncUsage({ quiet: true });
  requests[0].reject(new Error('offline'));
  await sync;
  assert.equal(state.snapshot, previous);
  assert.equal(state.range, 30);
  assert.equal(state.syncError, true);
  assert.equal(state.syncing, false);
});

test('a failed first load shows an empty dashboard rather than sample data', async () => {
  state.snapshot = emptySnapshot;
  const sync = syncUsage({ quiet: true });
  requests[0].reject(new Error('offline'));
  await sync;
  assert.equal(state.snapshot.fetchedAt, null);
  assert.deepEqual([state.snapshot.providers, state.snapshot.codexAccounts, state.snapshot.daily], [[], [], []]);
  assert.equal(state.syncError, true);
  assert.equal(requests.length, 1);
});

test('one unreadable account keeps its last token total for the same range only', async () => {
  state.snapshot.codexAccounts = [codexAccount('work', [], { rangeTokens: 500 })];
  for (const [rangeKey, expected] of [['30', 500], ['7', undefined]]) {
    const sync = syncUsage({ quiet: true });
    requests.at(-1).resolve(snapshot({ rangeKey, codexAccounts: [codexAccount('work', [], { usageExact: false })] }));
    await sync;
    assert.equal(state.snapshot.codexAccounts[0].rangeTokens, expected);
  }
});

// Last, because a newer allowance stays in effect for every later sync.
test('a slow history answer cannot replace newer allowances, but updates range tokens', async () => {
  const account = remainingPercent => codexAccount('work', [{ tag: '5H', remainingPercent, resetsAt: inOneHour() }]);
  const sync = syncUsage({ quiet: true });
  applyAllowances({ fetchedAt: 300, codexAccounts: [account(90)], claudeAccounts: [] });
  requests[0].resolve(snapshot({ allowanceFetchedAt: 200, codexAccounts: [{ ...account(10), rangeTokens: 250 }] }));
  await sync;
  const [{ windows, rangeTokens }] = state.snapshot.codexAccounts;
  assert.equal(windows[0].remainingPercent, 90);
  assert.equal(rangeTokens, 250);
});

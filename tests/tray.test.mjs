import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyTrayStatus, sanitizeTrayStatus, trayMenuLabels, trayTitle, trayTooltip } from '../desktop/tray-status.mjs';
import { claudeAccount, codexAccount, inOneHour, installPage, snapshot } from './dom.mjs';

const page = installPage('?surface=tray');
const { state } = await import('../app/state.js');
const { setVisible, update } = await import('../app/render.js');

test('the popover renders compact content only and reports status while closed', () => {
  const compact = page.node('#compact-headroom');
  state.snapshot = snapshot({
    claudeAccounts: [claudeAccount('Claude', [{ tag: '5H', remaining: 0.2, resetsAt: inOneHour() }])],
    codexAccounts: [codexAccount('Work', [{ tag: '5H', remainingPercent: 45, resetsAt: inOneHour() }, { tag: '7D', remainingPercent: null }])]
  });
  update();
  assert.equal(compact.writes, 1);
  assert.equal(page.node('#subscriptions').writes, 0);
  setVisible(false);
  update();
  assert.equal(compact.writes, 1);
  assert.equal(page.trayReports.length, 2);
  setVisible(true);
  assert.equal(compact.writes, 2);

  const status = sanitizeTrayStatus(page.trayReports.at(-1));
  assert.equal(trayTitle(status), 'C1 45%/— · Claude 1%');
  assert.equal(status.warningCount, 1);
});

test('menu-bar text keeps unknown, exhausted, and fractional allowances distinct', () => {
  const status = sanitizeTrayStatus({ paused: true, warningCount: 1, accounts: [{ tag: 'C1', profile: 'Work', windows: [
    { tag: '5H', remaining: null }, { tag: '7D', remaining: 0 }, { tag: '30D', remaining: 0.2 }
  ] }] });
  assert.equal(trayTitle(status), 'C1 —/0%/1%');
  assert.equal(trayTooltip(status), 'Pulse · C1 Work: 5H —, 7D 0%, 30D 1% · 1 warning · sync paused');
  assert.deepEqual(trayMenuLabels(status), ['C1 Work · 5H — · 7D 0% · 30D 1%', 'Sync paused']);
  assert.equal(trayTitle(emptyTrayStatus), '');
  assert.match(trayTooltip(emptyTrayStatus), /no account limits reported/);
});

test('an oversized or malformed status report is bounded', () => {
  assert.deepEqual(sanitizeTrayStatus(null), emptyTrayStatus);
  const status = sanitizeTrayStatus({ warningCount: 1e6, accounts: Array(50).fill({ tag: 'x'.repeat(500), windows: 'no' }) });
  assert.equal(status.accounts.length, 8);
  assert.deepEqual(status.accounts[0], { tag: 'x'.repeat(12), profile: '', windows: [] });
  assert.equal(status.warningCount, 99);
});

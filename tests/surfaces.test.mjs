import assert from 'node:assert/strict';
import test from 'node:test';
import { installPage, snapshot } from './dom.mjs';

const page = installPage();
const { state } = await import('../app/state.js');
const { update } = await import('../app/render.js');
const { handleKeydown, setCompactMode, setPanel } = await import('../app/panels.js');

const press = (key, options) => {
  const event = { key, prevented: false, preventDefault() { this.prevented = true; }, ...options };
  handleKeydown(event);
  return event.prevented;
};

test('leaving the compact view renders the newest snapshot', () => {
  state.snapshot = snapshot();
  state.compactMode = true;
  const before = page.node('#subscriptions').writes;
  update();
  assert.equal(page.node('#subscriptions').writes, before, 'the covered dashboard is not rendered');
  setCompactMode(false);
  assert.equal(page.node('#subscriptions').writes, before + 1);
  assert.equal(page.document.activeElement, page.node('#compact-view-button'));
});

test('a hidden window renders once, when it is visible again', async () => {
  const { renderPending } = await import('../app/render.js');
  const grid = page.node('#subscriptions');
  const before = grid.writes;
  page.document.hidden = true;
  update();
  update();
  assert.equal(grid.writes, before);
  page.document.hidden = false;
  renderPending();
  renderPending();
  assert.equal(grid.writes, before + 1);
});

test('panels take focus, make the page inert, and return focus to their opener', () => {
  const opener = page.node('#open-alerts');
  const [close, setting] = [page.node('notifications-close'), page.node('first-setting')];
  page.node('#notifications-panel').children.push(close);
  page.node('#settings-panel').children.push(setting);
  opener.focus();
  setPanel('notifications-panel');
  assert.equal(page.document.activeElement, close);
  assert.equal(page.node('.app-shell').inert, true);
  setPanel('settings-panel');
  assert.equal(page.document.activeElement, setting);
  assert.equal(page.node('#notifications-panel').hidden, true);
  setPanel(null);
  assert.equal(page.document.activeElement, opener);
  assert.equal(page.node('.app-shell').inert, false);
});

test('Tab stays inside an open panel and Escape closes it', () => {
  const opener = page.node('#settings-button');
  const [first, last] = [page.node('first'), page.node('last')];
  page.node('#settings-panel').children = [first, last];
  opener.focus();
  setPanel('settings-panel');
  last.focus();
  assert.equal(press('Tab'), true);
  assert.equal(page.document.activeElement, first);
  press('Tab', { shiftKey: true });
  assert.equal(page.document.activeElement, last);
  press('Escape');
  assert.equal(page.document.activeElement, opener);
  assert.equal(page.node('#settings-panel').hidden, true);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { anHourAgo, claudeAccount, codexAccount, inOneHour, installPage, snapshot } from './dom.mjs';

const page = installPage();
const { state, availability, dailyValue, headroom, subscriptions } = await import('../app/state.js');
const { formatResetDate, resetLabel } = await import('../app/format.js');
const { percentLabel, roundPercent } = await import('../app/percent.js');
const { renderLimits } = await import('../app/limits.js');
const { renderCompactView } = await import('../app/compact.js');
const { renderInsights } = await import('../app/insights.js');
const { notificationItems } = await import('../app/notifications.js');
const { setupChartTooltip } = await import('../app/chart.js');

/** Renders the allowance cards and the compact view for these accounts. */
function render(accounts) {
  state.snapshot = snapshot(accounts);
  renderLimits();
  renderCompactView();
  return { cards: page.html('#subscriptions'), compact: page.html('#compact-headroom') };
}

test('banked resets appear on cards and in the compact view, including an explicit zero', () => {
  for (const [bankedResets, pattern] of [[3, /<strong>3<\/strong> banked resets/], [0, /<strong>0<\/strong> banked resets/]]) {
    const { cards, compact } = render({ codexAccounts: [codexAccount('work', [], { bankedResets })] });
    assert.match(cards, pattern);
    assert.match(compact, pattern);
  }
  assert.doesNotMatch(render({ codexAccounts: [codexAccount('work')] }).cards, /banked resets/);
});

test('Claude and Codex accounts keep their own identity, limits, and balances', () => {
  const { cards, compact } = render({
    claudeAccounts: [
      claudeAccount('Personal', [{ tag: '5H', label: '5 hour window', remaining: 35, resetsAt: inOneHour() }], { bankedResets: 2 }),
      claudeAccount('Work', [{ tag: '7D', label: 'Weekly window', remaining: 62, resetsAt: inOneHour() }])
    ],
    codexAccounts: [codexAccount('Codex one', [{ tag: '5H', remainingPercent: 80, resetsAt: inOneHour() }]), codexAccount('Codex two')]
  });
  assert.deepEqual(subscriptions().map(({ tag }) => tag), ['✳', '✳', 'C1', 'C2']);
  assert.deepEqual(headroom().map(({ profile, remaining }) => [profile, remaining]), [['Personal', 35], ['Work', 62], ['Codex one', 80]]);
  assert.equal(cards.match(/<article/g).length, 4);
  assert.match(cards, /35% left/);
  assert.match(cards, /Weekly window/);
  for (const text of ['Personal', 'Work', 'Codex one', '35%', '62%', '80%']) assert.ok(compact.includes(text), text);
});

test('a signed-in Claude account stays visible without a reported allowance', () => {
  const { cards, compact } = render({ claudeAccounts: [claudeAccount('Claude'), claudeAccount('Signed out', [], { connected: false })] });
  assert.match(cards, /No current allowance reported/);
  assert.match(compact, /No current limit reported/);
  assert.doesNotMatch(cards, /Signed out/);
});

test('unknown and elapsed windows are never shown as depleted or full', () => {
  const windows = [
    { tag: '5H', label: '5 hour window', remaining: null, resetsAt: inOneHour() },
    { tag: '7D', label: 'Weekly window', remaining: 0, resetsAt: anHourAgo() }
  ];
  const { cards, compact } = render({
    claudeAccounts: [claudeAccount('Claude', windows)],
    codexAccounts: [codexAccount('Codex', windows.map(({ remaining, ...window }) => ({ ...window, remainingPercent: remaining })))]
  });
  assert.equal(headroom().length, 0);
  assert.deepEqual(notificationItems().filter(({ level }) => level !== 'info'), []);
  assert.deepEqual(subscriptions().map(account => availability(account).tone), ['unknown', 'unknown']);
  assert.match(cards, /Not reported/);
  assert.doesNotMatch(cards, /\b(?:0|100)% left|aria-valuenow/);
  assert.doesNotMatch(compact, /null|undefined|is-low/);
});

test('a positive fraction stays visible and an exact zero is exhausted', () => {
  const { cards } = render({ codexAccounts: [codexAccount('known', [
    { tag: '5H', remainingPercent: 0.2, resetsAt: inOneHour() },
    { tag: '7D', remainingPercent: 0, resetsAt: inOneHour() }
  ])] });
  assert.deepEqual([0.2, 0, null, '', false, 'x', 140].map(roundPercent), [1, 0, null, null, null, null, 100]);
  assert.equal(percentLabel(null), '—');
  assert.equal(headroom()[0].remaining, 0);
  assert.equal(availability(subscriptions()[0]).tone, 'depleted');
  assert.match(cards, /1% left/);
  assert.match(cards, /0% left/);
  assert.match(cards, /aria-valuenow="0\.2"/);
});

test('cached limits are labelled with their age and retry message', () => {
  const { cards, compact } = render({ claudeAccounts: [claudeAccount('Claude', [{ tag: '5H', remaining: 53, resetsAt: inOneHour() }], {
    stale: true, fetchedAt: Date.now() - 120_000, message: 'Retrying in 20 minutes. <private>'
  })] });
  assert.equal(availability(subscriptions()[0]).label, 'Cached allowance');
  assert.match(cards, /53% left/);
  assert.match(cards, /Cached limits · Last checked 2m ago/);
  assert.match(cards, /Retrying in 20 minutes\. &lt;private&gt;/);
  assert.match(compact, /Cached ·/);
});

test('account text is escaped before it reaches the page', () => {
  const { cards, compact } = render({ codexAccounts: [codexAccount('<img src=x onerror=alert(1)>')] });
  for (const html of [cards, compact]) {
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(html, /<img src=x/);
  }
});

test('reset labels use the local calendar with an explicit time zone', () => {
  const timestamp = Date.parse('2026-09-25T23:30:00Z') / 1000;
  const expected = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(timestamp * 1000);
  assert.equal(formatResetDate(timestamp), expected);
  assert.equal(resetLabel(null), 'reset time unavailable');
  assert.match(resetLabel(anHourAgo()), /awaiting sync/);
});

test('daily tokens never fall back to a cost value', () => {
  const point = { codex: 10, codexTokens: 0, claude: 3 };
  assert.deepEqual([dailyValue(point, 'codex', 'tokens'), dailyValue(point, 'claude', 'tokens'), dailyValue(point, 'codex', 'cost')], [0, 0, 10]);
});

test('unchanged insights keep their elements, so polling never takes focus', () => {
  state.snapshot = snapshot({ daily: [{ date: '2026-10-01', codex: 1 }], providers: [{ id: 'codex', name: 'Codex', cost: 1, tokens: 5, color: '#fff' }] });
  const insights = page.node('#usage-insights');
  renderInsights();
  const { writes } = insights;
  renderInsights();
  assert.equal(insights.writes, writes);
  state.metric = 'tokens';
  renderInsights();
  assert.equal(insights.writes, writes + 1);
  state.metric = 'cost';
});

test('chart pointer moves collapse into one frame, which leaving cancels', () => {
  state.snapshot = snapshot({ daily: [{ date: '2026-10-01', codex: 1 }], providers: [{ id: 'codex', shortName: 'Codex', color: '#fff' }] });
  setupChartTooltip();
  const { mousemove, mouseleave } = page.node('#chart-area').listeners;
  mousemove({ clientX: 20, clientY: 20 });
  mousemove({ clientX: 40, clientY: 30 });
  assert.equal(page.frames.size, 1);
  page.frames.get(1)();
  page.frames.clear();
  assert.equal(page.node('#chart-hover-line').attributes.x1, 40);
  mousemove({ clientX: 60, clientY: 30 });
  mouseleave();
  assert.equal(page.frames.size, 0);
  assert.equal(page.node('#chart-tooltip').hidden, true);
});

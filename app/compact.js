// The menu-bar popover, which is also the browser's compact view.
import { escapeHtml, formatCompact, formatCurrency, resetLabel } from './format.js';
import { icon } from './icons.js';
import { bankedResetBadge } from './limits.js';
import { alertButton, alerts } from './notifications.js';
import { percentLabel } from './percent.js';
import { isTray, planLabel, rangeLabel, state, subscriptions } from './state.js';

function compactWindow({ tag, remaining, resetsAt, stale }, accountStale) {
  return `<div class="compact-window ${remaining !== null && remaining < 20 ? 'is-low' : ''}">
    <div><i>${escapeHtml(tag)}</i><small>${accountStale || stale ? 'Cached · ' : ''}${resetLabel(resetsAt)}</small><b>${percentLabel(remaining)}</b></div>
    <div class="compact-meter"><span style="width:${remaining ?? 0}%"></span></div>
  </div>`;
}

const compactAccount = account => `<div class="compact-account" data-provider="${account.providerId}">
  <div class="compact-identity"><span>${account.tag}</span><span><strong>${escapeHtml(account.profile)}</strong><small>${escapeHtml(planLabel(account.plan))}</small>${bankedResetBadge(account, 'compact-banked')}</span></div>
  <div class="compact-windows">${account.windows.map(window => compactWindow(window, account.stale)).join('') || '<small>No current limit reported</small>'}</div>
</div>`;

export function renderCompactView() {
  const { summary } = state.snapshot;
  const metric = (label, value) => `<div><span>${label}</span><strong>${value}</strong></div>`;
  document.querySelector('#compact-headroom').innerHTML = subscriptions().map(compactAccount).join('') || '<p class="empty-copy">No account limits reported.</p>';
  document.querySelector('#compact-alerts').innerHTML = alerts().slice(0, 2).map(alertButton).join('') || `<div class="compact-clear">${icon('check')}<span>Nothing needs attention</span></div>`;
  document.querySelector('#compact-total').textContent = formatCurrency(summary.totalCost);
  document.querySelector('#compact-period').textContent = `${rangeLabel()} · API estimate`;
  document.querySelector('#compact-status').innerHTML = metric('Processed tokens', formatCompact(summary.totalTokens)) + metric('Cache savings', formatCurrency(summary.cacheSavings)) + metric('Sessions', summary.sessions ?? 0);
}

/** Keeps the menu-bar title current, even while the popover is closed. */
export function reportTrayStatus() {
  if (!isTray) return;
  const accounts = subscriptions().map(({ providerId, tag, profile, windows }) => ({
    tag: providerId === 'claude' ? 'Claude' : tag,
    profile,
    windows: windows.map(({ tag, remaining }) => ({ tag, remaining }))
  }));
  window.pulseDesktop?.reportTrayStatus({
    // The menu bar lists Codex first, in the order the accounts are numbered.
    accounts: [...accounts.filter(({ tag }) => tag !== 'Claude'), ...accounts.filter(({ tag }) => tag === 'Claude')],
    warningCount: alerts().length,
    paused: state.paused
  });
}

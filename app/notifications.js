import { escapeHtml, formatCompact, plural, resetLabel } from './format.js';
import { icon } from './icons.js';
import { percentLabel } from './percent.js';
import { balances, headroom, state, writeStored } from './state.js';

export function notificationItems() {
  const { settings, snapshot } = state;
  const items = settings.notifyCritical ? headroom().filter(({ remaining }) => remaining < 20).map(({ id, profile, label, remaining, resetsAt }) => ({
    id: `headroom-${id}-${remaining}`,
    level: remaining ? 'warning' : 'critical',
    icon: remaining ? 'shield' : 'alert',
    title: remaining ? `${profile} headroom is ${percentLabel(remaining)}` : `${profile} window depleted`,
    detail: `${label} · ${resetLabel(resetsAt)}`,
    target: '#limits'
  })) : [];
  const { usageCredits } = balances();
  if (usageCredits > 0) items.push({
    id: `credits-${usageCredits.toFixed(2)}`, level: 'info', icon: 'layers',
    title: `${formatCompact(usageCredits)} usage credits available`, detail: 'Provider-reported Codex balance', target: '#limits'
  });
  if (settings.notifySync && snapshot.fetchedAt) items.push({
    id: `sync-${new Date(snapshot.fetchedAt).toISOString().slice(0, 16)}`, level: 'info', icon: 'check',
    title: 'Local adapters synced', detail: `${snapshot.providers.length} providers · ${snapshot.summary.sessions ?? 0} sessions observed`, target: '#activity-log'
  });
  return items;
}

export const alerts = () => notificationItems().filter(item => item.level !== 'info');

const copy = ({ title, detail }) => `<span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(detail)}</small></span>`;

export const alertButton = item => `<button class="alert ${item.level}" type="button" data-target="${item.target}">${icon(item.icon)}${copy(item)}</button>`;

let rendered = '';

export function renderNotifications() {
  const items = notificationItems();
  const unread = items.filter(({ id }) => !state.readNotifications.has(id)).length;
  const markup = items.map(item => `<button class="notification-item ${item.level} ${state.readNotifications.has(item.id) ? 'is-read' : ''}" type="button" data-notification="${escapeHtml(item.id)}" data-target="${item.target}">${icon(item.icon)}${copy(item)}<i></i></button>`).join('')
    || `<div class="notification-empty">${icon('check')}<strong>You are all caught up</strong><small>No alerts or sync events are available.</small></div>`;

  // Polling must not take focus from a notification while the panel is open.
  if (markup !== rendered) {
    const list = document.querySelector('#notification-list');
    const focused = document.activeElement?.dataset?.notification;
    list.innerHTML = markup;
    rendered = markup;
    if (focused) {
      const replacement = [...list.querySelectorAll('[data-notification]')].find(item => item.dataset.notification === focused);
      (replacement ?? document.querySelector('#mark-all-read')).focus({ preventScroll: true });
    }
  }
  document.querySelector('#notification-summary').textContent = `${unread || 'No'} unread ${plural(unread, 'notification')}`;
  document.querySelector('#notification-dot').hidden = !unread;
  document.querySelector('#nav-alert-count').textContent = String(alerts().length).padStart(2, '0');
}

export function markRead(ids) {
  for (const id of ids) state.readNotifications.add(id);
  // Only ids that can still appear are worth storing.
  const current = new Set(notificationItems().map(item => item.id));
  state.readNotifications = new Set([...state.readNotifications].filter(id => current.has(id)));
  writeStored('read-notifications', [...state.readNotifications]);
  renderNotifications();
}

const attentionCard = (kicker, title, action, body) => `<article class="attention-card">
  <div class="attention-head"><span><i>${kicker}</i><strong>${title}</strong></span>${action}</div>${body}
</article>`;

export function renderAttention() {
  const windows = headroom().slice(0, 3);
  const { bankedResets, usageCredits } = balances();
  const urgent = alerts();
  const rows = windows.map(({ profile, label, remaining, resetsAt }) => `<div class="headroom-row ${remaining < 20 ? 'is-low' : ''}">
    <div><span>${escapeHtml(profile)} · ${escapeHtml(label)}</span><small>${resetLabel(resetsAt)}</small></div>
    <strong>${percentLabel(remaining)}</strong>
    <div class="headroom-track"><span style="width:${remaining}%"></span></div>
  </div>`).join('');
  const clear = `<div class="attention-clear">${icon('check')}${copy({ title: 'No urgent alerts', detail: windows.length ? 'No reported window is critically low.' : 'No current allowance is reported.' })}</div>`;

  document.querySelector('#attention-grid').innerHTML = [
    attentionCard('Headroom', 'Lowest limits', '<button type="button" data-target="#limits">Review</button>',
      `<div class="headroom-list">${rows || '<p class="empty-copy">No hosted usage windows reported.</p>'}</div>`),
    attentionCard('Balances', 'Provider-reported', '<button type="button" data-target="#limits">Details</button>', `<div class="balance-pair">
      <div><span>Banked resets</span><strong>${bankedResets ?? 'Not reported'}</strong><small>Only shown when a provider supplies it</small></div>
      <div><span>Usage credits available</span><strong>${usageCredits > 0 ? formatCompact(usageCredits) : 'None reported'}</strong><small>Current provider balance</small></div>
    </div>`),
    attentionCard('Alerts', urgent.length ? `${urgent.length} need review` : 'Nothing urgent', '<button type="button" data-open-notifications>Open all</button>',
      `<div class="attention-alerts">${urgent.slice(0, 2).map(alertButton).join('') || clear}</div>`)
  ].join('');
}

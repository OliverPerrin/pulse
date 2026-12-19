// Turns a renderer's status report into menu-bar text. The payload crosses
// from a sandboxed page, so every field is bounded before it is used.
import { percentLabel, safePercent } from '../app/percent.js';

export const emptyTrayStatus = { accounts: [], warningCount: 0, paused: false };

const text = (value, length) => String(value ?? '').slice(0, length);
const list = (value, length) => Array.isArray(value) ? value.slice(0, length) : [];

export const sanitizeTrayStatus = payload => ({
  accounts: list(payload?.accounts, 8).map(account => ({
    tag: text(account?.tag, 12),
    profile: text(account?.profile, 80),
    windows: list(account?.windows, 4).map(window => ({ tag: text(window?.tag, 12), remaining: safePercent(window?.remaining) }))
  })),
  warningCount: Math.min(99, Math.max(0, Number(payload?.warningCount) || 0)),
  paused: Boolean(payload?.paused)
});

const windowList = (windows, separator) => windows.map(({ tag, remaining }) => `${tag} ${percentLabel(remaining)}`).join(separator) || 'not reported';

export const trayTitle = ({ accounts }) => accounts
  .map(({ tag, windows }) => `${tag} ${windows.map(({ remaining }) => percentLabel(remaining)).join('/') || '—'}`)
  .join(' · ');

export const trayTooltip = ({ accounts, warningCount, paused }) => [
  'Pulse',
  ...(accounts.length ? accounts.map(({ tag, profile, windows }) => `${tag} ${profile}: ${windowList(windows, ', ')}`) : ['no account limits reported']),
  `${warningCount} warning${warningCount === 1 ? '' : 's'}`,
  paused ? 'sync paused' : 'sync healthy'
].join(' · ');

export const trayMenuLabels = ({ accounts, paused }) => [
  ...(accounts.length ? accounts.map(({ tag, profile, windows }) => `${tag} ${profile} · ${windowList(windows, ' · ')}`) : ['Waiting for usage snapshot']),
  paused ? 'Sync paused' : 'Sync healthy'
];

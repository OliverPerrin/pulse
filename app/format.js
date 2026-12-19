// Building an Intl formatter costs far more than using one, and a full render
// formats hundreds of values, so each one is built once.
const formatters = new Map();

function formatter(Type, options) {
  const key = Type.name + JSON.stringify(options);
  if (!formatters.has(key)) formatters.set(key, new Type('en-US', options));
  return formatters.get(key);
}

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Every provider-supplied string reaches the DOM through a template. */
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => escapes[character]);

export const plural = (count, noun) => `${noun}${count === 1 ? '' : 's'}`;

export const formatCurrency = (value, digits = 2) => formatter(Intl.NumberFormat, {
  style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits
}).format(Number(value) || 0);

const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];

export function formatCompact(value, digits = 2) {
  const number = Number(value) || 0;
  const unit = units.find(([threshold]) => Math.abs(number) >= threshold);
  if (!unit) return formatter(Intl.NumberFormat, { maximumFractionDigits: digits }).format(number);
  const scaled = number / unit[0];
  return Number(scaled.toFixed(scaled >= 100 ? 0 : digits)) + unit[1];
}

export const formatShare = value => value > 0 && value < 0.1 ? '<0.1%' : `${value.toFixed(1)}%`;

const shortDate = { month: 'short', day: 'numeric' };

/** Formats a `YYYY-MM-DD` day at noon, so no time zone can shift it. */
export const formatDate = (date, options = {}) =>
  formatter(Intl.DateTimeFormat, { ...shortDate, ...options }).format(new Date(`${date}T12:00:00`));

export const formatResetDate = seconds => formatter(Intl.DateTimeFormat, {
  weekday: 'short', ...shortDate, hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
}).format(new Date(seconds * 1000));

const twoDigits = value => String(value).padStart(2, '0');

export const formatCountdown = seconds => `${twoDigits(Math.floor(seconds / 60))}:${twoDigits(seconds % 60)}`;

export function formatAge(timestamp) {
  if (!timestamp) return 'Time not reported';
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return 'just now';
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}

export function resetLabel(seconds) {
  if (!seconds) return 'reset time unavailable';
  const minutes = Math.floor((seconds * 1000 - Date.now()) / 60_000);
  if (minutes < 0) return 'Reset passed · awaiting sync';
  if (minutes < 1440) return `resets in ${Math.floor(minutes / 60)}h ${twoDigits(minutes % 60)}m`;
  return `resets in ${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h`;
}

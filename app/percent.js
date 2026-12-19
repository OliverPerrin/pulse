// Shared by the dashboard, compact view, and menu bar, so all three always
// agree on a percentage. An unreported value is null, never zero.

export function safePercent(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : null;
}

/** A positive remainder never rounds down to an exhausted 0%. */
export function roundPercent(value) {
  const percent = safePercent(value);
  return percent ? Math.max(1, Math.round(percent)) : percent;
}

export const percentLabel = value => {
  const percent = roundPercent(value);
  return percent === null ? '—' : `${percent}%`;
};

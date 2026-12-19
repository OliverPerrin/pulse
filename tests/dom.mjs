// A minimal page for testing the renderer modules without a browser. They read
// the page once, at import time, so call `installPage` before importing them.

export function installPage(search = '') {
  const nodes = new Map();
  const timers = { frames: new Map() };
  const classes = () => {
    const names = new Set();
    return {
      add: name => names.add(name),
      remove: name => names.delete(name),
      contains: name => names.has(name),
      toggle: (name, on = !names.has(name)) => { if (on) names.add(name); else names.delete(name); }
    };
  };
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      writes: 0, markup: '', textContent: '', children: [], attributes: {}, listeners: {}, dataset: {}, style: {},
      isConnected: true, hidden: false, classList: classes(),
      get innerHTML() { return this.markup; },
      set innerHTML(value) { this.markup = value; this.writes += 1; },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, handler) { this.listeners[name] = handler; },
      querySelectorAll() { return this.children; },
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 760 }),
      focus() { document.activeElement = this; }
    });
    return nodes.get(selector);
  };
  const document = { hidden: false, activeElement: null, body: node('body'), querySelector: node, querySelectorAll: () => [] };
  const trayReports = [];
  Object.assign(globalThis, {
    document,
    window: { location: { search }, pulseDesktop: { reportTrayStatus: status => trayReports.push(status) } },
    localStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: callback => { const id = timers.frames.size + 1; timers.frames.set(id, callback); return id; },
    cancelAnimationFrame: id => timers.frames.delete(id)
  });
  return { node, document, trayReports, frames: timers.frames, html: selector => node(selector).innerHTML };
}

export const inOneHour = () => Math.floor(Date.now() / 1000) + 3600;
export const anHourAgo = () => Math.floor(Date.now() / 1000) - 3600;

export const codexAccount = (id, windows = [], extra = {}) => ({
  id, profile: id, plan: 'plus', planSource: 'providerReported', connected: true,
  exact: true, rateFetchedAt: Date.now(), usageExact: true, usageFetchedAt: Date.now(), windows, ...extra
});

export const claudeAccount = (id, limits = [], extra = {}) => ({
  id, profile: id, plan: 'Pro', planSource: 'providerReported', connected: true, fetchedAt: Date.now(), limits, ...extra
});

export const snapshot = (extra = {}) => ({
  fetchedAt: Date.now(), rangeDays: 30, rangeKey: '30', providers: [], models: [], daily: [],
  codexAccounts: [], claudeAccounts: [], summary: {}, ...extra
});

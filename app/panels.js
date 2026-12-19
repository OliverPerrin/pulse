// Side panels, the compact toggle, and navigation between sections.
import { renderVisible } from './render.js';
import { isTray, state } from './state.js';

const panelButtons = { 'notifications-panel': '#notifications-button', 'settings-panel': '#settings-button' };
let openPanel = null;
let returnFocus = null;

const focusable = panel => [...panel.querySelectorAll('button, a[href], input, select, [tabindex]:not([tabindex="-1"])')]
  .filter(element => !element.disabled && element.getClientRects().length);

/** Opens one side panel, or closes the open one when `id` is null. */
export function setPanel(id = null) {
  if (id === openPanel) return;
  if (!openPanel) returnFocus = document.activeElement;
  openPanel = id;
  for (const [panelId, button] of Object.entries(panelButtons)) {
    document.querySelector(`#${panelId}`).hidden = panelId !== id;
    document.querySelector(button).setAttribute('aria-expanded', String(panelId === id));
  }
  document.querySelector('#panel-scrim').hidden = !id;
  document.body.classList.toggle('panel-open', Boolean(id));
  for (const selector of ['.app-shell', '#compact-dashboard']) document.querySelector(selector).inert = Boolean(id);
  if (id) focusable(document.querySelector(`#${id}`))[0]?.focus({ preventScroll: true });
  else if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
}

export const togglePanel = id => setPanel(openPanel === id ? null : id);

export function showDefinitions(selector) {
  setPanel('settings-panel');
  document.querySelector(selector).scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

export function setCompactMode(compact) {
  setPanel(null);
  state.compactMode = compact;
  renderVisible();
  document.querySelector(compact ? '#compact-sync' : '#compact-view-button').focus({ preventScroll: true });
}

export function openTarget(selector) {
  if (isTray) {
    window.pulseDesktop?.openMainWindow(selector);
    return;
  }
  if (state.compactMode) setCompactMode(false);
  setPanel(null);
  const target = document.querySelector(selector);
  if (!target) return;
  const disclosure = target.closest('details');
  if (disclosure) disclosure.open = true;
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
  target.scrollIntoView({ behavior, block: 'start' });
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  history.replaceState(null, '', selector);
}

function keepFocusInside(event) {
  const elements = focusable(document.querySelector(`#${openPanel}`));
  const [first, last] = [elements[0], elements.at(-1)];
  if (document.activeElement !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
}

export function handleKeydown(event) {
  if (openPanel && event.key === 'Tab') keepFocusInside(event);
  if (openPanel && event.key === 'Escape') {
    event.preventDefault();
    setPanel(null);
  }
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
    event.preventDefault();
    if (!isTray) setCompactMode(!state.compactMode);
  }
}

/** Highlights the sidebar link of the section in view. */
export function setupNavigation() {
  const links = new Map([...document.querySelectorAll('.nav-list a')].map(link => [document.querySelector(link.hash), link]));
  const visible = new Map();
  const activate = active => {
    for (const link of links.values()) {
      link.classList.toggle('active', link === active);
      if (link === active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  };
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
      if (isIntersecting) visible.set(target, intersectionRatio);
      else visible.delete(target);
    }
    const [section] = [...visible].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (section) activate(links.get(section));
  }, { rootMargin: '-18% 0px -68% 0px', threshold: [0, 0.2, 0.5] });
  for (const [section, link] of links) {
    observer.observe(section);
    link.addEventListener('click', event => {
      event.preventDefault();
      openTarget(link.hash);
      activate(link);
    });
  }
}

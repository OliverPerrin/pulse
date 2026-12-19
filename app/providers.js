// The provider setup dialog, which doubles as first-run onboarding.
import { escapeHtml } from './format.js';
import { providerGlyph } from './icons.js';
import { setPanel } from './panels.js';
import { showToast } from './render.js';
import { isTray } from './state.js';
import { reloadAllowances, syncAllowances, syncUsage } from './sync.js';

const kinds = {
  codex: { name: 'Codex', home: '~/.codex-work' },
  claude: { name: 'Claude Code', home: '~/.claude-work' },
  opencode: { name: 'OpenCode', home: '~/.config/opencode' },
  cursor: { name: 'Cursor' },
  commandcode: { name: 'Command Code' }
};
const homeHelp = 'The CLI home containing your existing configuration and sign-in.';
const openCodeHelp = 'The folder containing opencode.json. OpenCode exposes local history; subscription limits may be unavailable.';

const element = id => document.querySelector(`#${id}`);

function showError(message = '') {
  element('provider-error').textContent = message;
  element('provider-error').hidden = !message;
}

const profileRow = ({ id, provider, name, home, source, enabled, configExists }) => `<label class="profile ${enabled ? '' : 'is-disabled'}">
  ${providerGlyph(provider)}
  <span><strong>${escapeHtml(name)}</strong><small>${kinds[provider].name} · ${escapeHtml(source)}${configExists ? '' : ' · Folder not found'}</small><code title="${escapeHtml(home)}">${escapeHtml(home)}</code></span>
  <input type="checkbox" data-profile="${escapeHtml(id)}" ${enabled ? 'checked' : ''} aria-label="Enable ${escapeHtml(name)}" />
</label>`;

const noProfiles = '<div class="profiles-empty"><strong>No local profiles found yet.</strong><p>Sign in with your coding CLI, then scan again. You can also add a custom configuration folder below.</p></div>';

function renderProfiles({ providers, setupComplete }) {
  element('provider-dialog-title').textContent = providers.length ? 'Your tools. All in one place.' : 'Make room for your next idea.';
  element('profiles').innerHTML = providers.map(profileRow).join('') || noProfiles;
  element('finish-provider-setup').textContent = setupComplete ? 'Done' : 'Open dashboard';
  element('add-provider').open = !providers.length;
  showError();
}

async function request(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Provider settings are unavailable. Make sure the local Pulse server is running.');
  renderProfiles(payload);
  return payload;
}

async function save(action) {
  await request('/api/providers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) });
  void reloadAllowances();
}

/** Runs one action with its control disabled, and shows a failure in the dialog. */
async function run(control, action) {
  control.disabled = true;
  try {
    await action();
    return true;
  } catch (error) {
    showError(error.message);
    return false;
  } finally {
    control.disabled = false;
  }
}

const load = (scan = false) => run(element('rescan-providers'), async () => {
  const { setupComplete } = await request(`/api/providers${scan ? '?scan=1' : ''}`);
  if (!setupComplete && !isTray) showDialog();
});

function showDialog() {
  setPanel(null);
  if (!element('provider-dialog').open) element('provider-dialog').showModal();
}

function openProviderSetup() {
  showDialog();
  void load();
}

export async function setupProviders() {
  const dialog = element('provider-dialog');
  element('provider-setup-button').addEventListener('click', openProviderSetup);
  element('manage-sources').addEventListener('click', openProviderSetup);
  element('subscriptions').addEventListener('click', event => { if (event.target.closest('[data-open-providers]')) openProviderSetup(); });
  element('close-provider-dialog').addEventListener('click', () => dialog.close());
  element('rescan-providers').addEventListener('click', async () => {
    if (await load(true)) void syncAllowances(true);
  });
  element('finish-provider-setup').addEventListener('click', async ({ currentTarget }) => {
    if (!await run(currentTarget, () => save({ type: 'complete' }))) return;
    dialog.close();
    void syncUsage({ quiet: true });
  });
  element('profiles').addEventListener('change', async ({ target }) => {
    const saved = await run(target, () => save({ type: 'toggle', id: target.dataset.profile, enabled: target.checked }));
    if (!saved) target.checked = !target.checked;
  });
  element('provider-kind').addEventListener('change', ({ target: { value } }) => {
    element('provider-home').placeholder = kinds[value].home;
    element('provider-command').placeholder = value;
    element('provider-home-help').textContent = value === 'opencode' ? openCodeHelp : homeHelp;
  });
  element('provider-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const added = await run(element('save-provider'), () => save({ type: 'add', ...Object.fromEntries(new FormData(form)) }));
    if (!added) return;
    form.reset();
    element('add-provider').open = false;
    showToast('Provider added. Checking its connection.');
  });

  // Discovery comes first: it tells the server which accounts to read.
  await load();
  void syncAllowances();
}

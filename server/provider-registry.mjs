import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { readJson, writeJsonAtomically } from './util.mjs';

// Default configuration folder, and the files that show it is in use.
const adapters = {
  codex: { folder: '.codex', evidence: ['auth.json', 'config.toml'] },
  claude: { folder: '.claude', evidence: ['.credentials.json', 'settings.json', 'projects'] },
  cursor: { folder: '.cursor', evidence: ['settings.json', 'mcp.json', 'extensions'] },
  commandcode: { folder: '.commandcode', evidence: ['projects'] },
  opencode: { folder: '.config/opencode', evidence: ['opencode.json', 'opencode.jsonc'] }
};
const supported = Object.keys(adapters);
const homeVariables = { CODEX_HOME: 'codex', CLAUDE_CONFIG_DIR: 'claude' };
const shellFiles = ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile'];
const homeAssignment = /(?:^|[\s;'"])(?:export\s+)?(CODEX_HOME|CLAUDE_CONFIG_DIR)\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;"']+))/gm;
const controlCharacters = /[\x00-\x1f]/;
// Identities from before folders were hashed. Saved settings still use them.
const legacyIds = { '.codex': 'codex-main', '.codex_alt': 'codex-alt', '.codex_alt2': 'codex-alt2' };

const statOrNull = file => fs.stat(file).catch(() => null);
const exists = async file => Boolean(await statOrNull(file));

function expandPath(value, home) {
  return String(value || '').replace(/^~(?=\/|$)/, home).replace(/\$\{HOME\}|\$HOME\b/g, home);
}

export function validateProvider(input, home = homedir()) {
  const { provider } = input ?? {};
  if (!supported.includes(provider)) throw new Error('Choose a supported provider.');
  const name = String(input.name || '').trim();
  const directory = expandPath(input.home || path.join(home, adapters[provider].folder), home);
  const command = expandPath(input.command || provider, home);
  if (!name || name.length > 64 || controlCharacters.test(name)) throw new Error('Enter a name of 1–64 characters.');
  if (!path.isAbsolute(directory) || controlCharacters.test(directory)) throw new Error('Use an absolute configuration folder or a path starting with ~/.');
  const validCommand = command.length <= 1024 && !controlCharacters.test(command) && (path.isAbsolute(command) || /^[\w.-]+$/.test(command));
  if (!validCommand) throw new Error('Use an executable name or absolute path, without command arguments.');
  return { provider, name, home: path.normalize(directory), command };
}

/** Finds provider profiles on this Mac and stores which ones the user enabled. */
export function createProviderRegistry({ home = homedir(), env = process.env, configPath = path.join(home, '.config/pulse/providers.json') } = {}) {
  const defaultHome = provider => path.join(home, adapters[provider].folder);
  const commandFor = provider => env[`${provider.toUpperCase()}_BIN`] || provider;
  let settings = null;
  let settingsSignature = null;
  let scan = null;
  let scannedAt = 0;
  let writing = Promise.resolve();

  // Another Pulse process may have saved settings, so the file is checked first.
  async function loadSettings() {
    const stats = await statOrNull(configPath);
    const signature = stats ? `${stats.ino}:${stats.size}:${stats.mtimeMs}` : 'missing';
    if (settings && signature === settingsSignature) return;
    const stored = await readJson(configPath);
    const list = value => Array.isArray(value) ? value : [];
    settings = { version: 1, setupComplete: stored?.setupComplete === true, custom: list(stored?.custom), disabled: list(stored?.disabled) };
    settingsSignature = signature;
    scan = null;
  }

  function identity(provider, directory) {
    const legacy = provider === 'codex' && path.dirname(directory) === home && legacyIds[path.basename(directory)];
    return legacy || `${provider}-${createHash('sha256').update(directory).digest('hex').slice(0, 12)}`;
  }

  async function isExecutable(file) {
    const stats = await statOrNull(file);
    return Boolean(stats?.isFile() && stats.mode & 0o111);
  }

  async function findExecutable(provider) {
    const command = commandFor(provider);
    const candidates = path.isAbsolute(command) ? [command]
      : String(env.PATH || '').split(path.delimiter).filter(Boolean).map(folder => path.join(folder, command));
    for (const candidate of candidates) if (await isExecutable(candidate)) return candidate;
    return null;
  }

  async function scanProfiles() {
    const found = new Map();

    /** `explicit` profiles are listed even when their folder looks unused. */
    async function add(provider, location, source, { name, command, explicit = false } = {}) {
      const directory = path.normalize(expandPath(location, home));
      if (!path.isAbsolute(directory)) return;
      if (!explicit) {
        const evidence = await Promise.all(adapters[provider].evidence.map(file => exists(path.join(directory, file))));
        if (!evidence.some(Boolean)) return;
      }
      const id = identity(provider, directory);
      const folder = path.basename(directory);
      found.set(id, {
        id,
        provider,
        home: directory,
        name: name || folder,
        profile: name || folder.replace(/^\.codex_/, '.codex-'),
        command: command || commandFor(provider),
        source,
        enabled: !settings.disabled.includes(id)
      });
    }
    const defaultName = provider => provider === 'claude' ? 'Claude Code' : undefined;

    // Later sources describe a profile better, so they replace earlier ones.
    await Promise.all(supported.map(provider => add(provider, defaultHome(provider), 'Local configuration', { name: defaultName(provider) })));
    const entries = await fs.readdir(home, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.map(entry => {
      const provider = entry.isDirectory() && /^\.(codex|claude)[_-][\w.-]+$/.exec(entry.name)?.[1];
      return provider && add(provider, path.join(home, entry.name), 'Local configuration');
    }));
    for (const [variable, provider] of Object.entries(homeVariables)) {
      if (env[variable]) await add(provider, env[variable], 'Terminal environment');
    }

    // Only plain assignments are read. Shell files are never executed.
    for (const name of shellFiles) {
      const file = path.join(home, name);
      const stats = await statOrNull(file);
      if (!stats?.isFile() || stats.size > 256 * 1024) continue;
      const content = await fs.readFile(file, 'utf8').catch(() => '');
      for (const [, variable, ...values] of content.matchAll(homeAssignment)) {
        const directory = values.find(Boolean);
        if (!/[`()]/.test(directory)) await add(homeVariables[variable], directory, 'Terminal configuration');
      }
    }

    const t3 = await readJson(path.join(home, '.t3/userdata/settings.json'));
    for (const { driver, enabled, displayName, config } of Object.values(t3?.providerInstances || {}).filter(Boolean)) {
      if (!supported.includes(driver) || enabled === false) continue;
      await add(driver, config?.shadowHomePath || config?.homePath || defaultHome(driver), 'T3 Code', { name: displayName, command: config?.binaryPath });
    }

    for (const provider of supported) {
      if (found.has(identity(provider, defaultHome(provider)))) continue;
      const executable = await findExecutable(provider);
      if (executable) await add(provider, defaultHome(provider), 'Installed CLI', { name: defaultName(provider) || provider, command: executable, explicit: true });
    }

    for (const custom of settings.custom) {
      let entry;
      try { entry = validateProvider(custom, home); } catch { continue; }
      await add(entry.provider, entry.home, 'Added by you', { name: entry.name, command: entry.command, explicit: true });
    }

    const providers = await Promise.all([...found.values()].map(async item => ({ ...item, configExists: await exists(item.home) })));
    providers.sort((a, b) => supported.indexOf(a.provider) - supported.indexOf(b.provider) || a.home.localeCompare(b.home));
    return { setupComplete: settings.setupComplete, providers, scannedAt: Date.now() };
  }

  async function discover(force = false) {
    await loadSettings();
    if (!scan || (force && Date.now() - scannedAt >= 1000)) {
      scannedAt = Date.now();
      const started = scan = scanProfiles();
      started.catch(() => { if (scan === started) scan = null; });
    }
    return scan;
  }

  async function applyAction(action) {
    await loadSettings();
    const next = structuredClone(settings);
    const enable = id => { next.disabled = next.disabled.filter(item => item !== id); };
    if (action.type === 'add') {
      const entry = validateProvider(action, home);
      next.custom = next.custom.filter(item => item.provider !== entry.provider || path.normalize(expandPath(item.home, home)) !== entry.home);
      next.custom.push(entry);
      enable(identity(entry.provider, entry.home));
    } else if (action.type === 'toggle') {
      const { providers } = await discover();
      if (!providers.some(item => item.id === action.id)) throw new Error('Provider configuration was not found. Scan again.');
      enable(action.id);
      if (action.enabled === false) next.disabled.push(action.id);
    } else if (action.type === 'complete') {
      next.setupComplete = true;
    } else {
      throw new Error('Unknown provider action.');
    }
    await writeJsonAtomically(configPath, next);
    return discover();
  }

  /** Saves one change. Concurrent changes are applied in order. */
  function update(action) {
    const operation = writing.then(() => applyAction(action));
    writing = operation.catch(() => {});
    return operation;
  }

  return { discover, update };
}

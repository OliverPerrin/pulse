# Pulse

A local-first macOS app and dashboard for your AI coding usage: live allowances, reset times, tokens, and estimated API cost across Codex, Claude Code, Command Code, Cursor, and OpenCode.

[Download for Mac](https://github.com/OliverPerrin/pulse/releases/latest) · [Website and live demo](https://usagepulse.vercel.app) · [Contribute](CONTRIBUTING.md)

![Pulse dashboard with sample data](docs/screenshots/dashboard.webp)

The download targets Apple silicon. It is ad-hoc signed and not Apple-notarized, so macOS may ask you to allow it in System Settings → Privacy & Security after the first launch. Only allow an app you trust.

## Run from source

Use Node.js 24 or newer, and sign in to the coding CLIs you want to monitor. Missing providers stay unavailable.

```bash
git clone https://github.com/OliverPerrin/pulse.git
cd pulse
npm start              # Dashboard at http://127.0.0.1:5173, no dependencies needed

npm ci
npm run desktop        # The same dashboard in Electron, with a menu-bar item
```

| Command | Purpose |
| --- | --- |
| `npm test` | Regression tests on synthetic data |
| `npm run desktop:smoke` | Checks both desktop windows against a real local snapshot |
| `npm run desktop:pack` | Builds `release/mac-arm64/Pulse.app` |
| `npm run desktop:dist` | Builds the DMG in `release/` |
| `npm run site:build` | Builds the website into `site-dist/` |

## Project layout

| Folder | Contents |
| --- | --- |
| `server/` | Loopback HTTP server, provider adapters, pricing, and caches |
| `app/` | The dashboard: plain ES modules and one stylesheet, with no build step |
| `desktop/` | Electron windows, menu bar, and smoke test |
| `marketing/` | The website. Its demo is `app/` running on sample data |
| `scripts/` | Website build and the opt-in local updater |

## Where the numbers come from

Pulse reads local files and asks the CLIs you already signed in to. It never exposes credentials, and it sends no model prompts.

| Provider | Allowance and resets | History |
| --- | --- | --- |
| Codex | `account/rateLimits/read` from the CLI | T3 Code cache and local transcripts, topped up from `account/usage/read` |
| Claude Code | `get_usage` control request to the CLI | T3 Code cache and local transcripts |
| Command Code | Not reported | Local transcripts |
| OpenCode | Not reported | `opencode stats` |
| Cursor | Not reported | Not reported |

- **Cost is an API estimate**, not subscription spend. Tokens are priced with the LiteLLM rate table that T3 Code stores.
- **Nothing is invented.** A missing or expired allowance shows as unreported, never as 0% or 100%. Cached values are labelled.
- **Banked resets** appear only when a provider reports them, including an explicit zero.
- **History works best with T3 Code.** Pulse reads `usage-scan-cache-v*.json` and `usage-model-rates.json` in `~/.t3/userdata`, then adds newer activity from the transcripts. Without those files, history or pricing can be incomplete while live allowances still work.

On first launch, Pulse finds standard and alternate Codex and Claude homes, CLI folders named in your shell configuration (read as text, never executed), and providers configured in T3 Code. The Providers screen can rescan, disable a profile, or add one. Choices are stored in `~/.config/pulse/providers.json`.

## Polling and caching

The dashboard polls every five seconds. `/api/allowances` and `/api/usage` both answer from cache at once while one background refresh runs, so a slow history scan never holds up the allowance cards. Windows that are off screen keep the menu bar current but skip rendering. Override the defaults with environment variables:

| Variable | Default | Covers |
| --- | --- | --- |
| `PULSE_SNAPSHOT_TTL_MS` | `15000` | Assembled history |
| `PULSE_CODEX_TTL_MS` | `10000` | Codex CLI probes |
| `PULSE_OPENCODE_TTL_MS` | `60000` | `opencode stats` |
| `PULSE_PROVIDER_CONFIG_PATH` | `~/.config/pulse/providers.json` | Provider settings file |
| `PULSE_DESKTOP_PORT` | `5187`, or `5188` from source | Desktop server port |

## Security

The server binds to `127.0.0.1` and has no authentication, so do not put it behind a public proxy. Electron windows are sandboxed, without Node integration, behind a narrow preload bridge. The dashboard itself loads nothing from the internet; only the provider CLIs make network requests. See [SECURITY.md](SECURITY.md) to report a vulnerability privately.

## Automatic local updates

On an Apple silicon Mac, Pulse can rebuild and install itself after each push to `main`:

```bash
npm run updater:enable   # Check GitHub every 60 seconds while logged in
npm run updater:status   # Last check, installed commit, and any error
npm run updater:check    # Check now
npm run updater:disable
```

Enabling this builds and runs future code from `main` automatically. Leave it off if you prefer to review updates first.

Each new commit is built in a private checkout under `~/Library/Application Support/Pulse Updater`, never in your working copy. It must pass the tests, signature verification, and the packaged smoke test before it replaces `/Applications/Pulse.app`. If the new app does not show live data, the previous one is restored. Failed commits retry with backoff. Run `updater:enable` again after changing the updater or moving Node.

## Releases and website

DMGs are attached to GitHub Releases. Each release includes a `Pulse-arm64.dmg` asset, which the website's download button links to. Vercel builds the website from `vercel.json` on each push.

## License

[MIT](LICENSE). The bundled Manrope and DM Mono fonts use the [SIL Open Font License](app/fonts/OFL.txt).

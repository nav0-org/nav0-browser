# CLAUDE.md - Nav0 Browser

## Project Overview

Nav0 is a minimal, privacy-focused web browser built on Electron. The philosophy is **"Browse. Nothing More."** — a lightweight, open-source browser with zero telemetry, zero tracking, and zero data collection.

- **Version**: 0.2.9
- **License**: MIT
- **Author**: Ketan Patil
- **Repo**: https://github.com/nav0-org/nav0-browser
- **Docs site**: lives in a separate repo at https://github.com/nav0-org/website

## Quick Reference

```bash
npm run start          # Run in development mode (electron-forge start)
npm run make           # Build distributable packages
npm run package        # Package without creating distributables
npm run lint           # Run all linters (ts, css, html)
npm run lint:ts        # Run ESLint on .ts/.tsx files
npm run lint:css       # Run Stylelint on .css files
npm run lint:html      # Run HTMLHint on src/**/*.html
npm run format         # Run Prettier across the repo
npm run format:check   # Verify formatting without writing
npm run test:perf      # Run Puppeteer-based performance tests
npm run test:data      # Run data consumption tests
npm run rebuild        # Rebuild native modules (better-sqlite3)
```

Husky runs `lint-staged` on every commit (see `package.json` → `lint-staged`), so staged files get ESLint/Stylelint/HTMLHint + Prettier automatically.

## Architecture

### Multi-Process Model (Electron)

```
Main Process (src/main/)          Renderer Process (src/renderer/)
├── Browser managers              ├── Browser layout (tabs, nav, find, perms)
├── Database (SQLite)             ├── Built-in pages (history, bookmarks, …)
├── Settings enforcement          ├── Unified overlay (command-k, alerts, …)
├── Ad blocker                    ├── Display-capture picker
├── CLI args & installer          └── Common utilities
├── Session restore
└── Window/tab lifecycle
        ↕ IPC via preload scripts (src/preload/)
```

- **Main process** (`src/main/`): System-level operations — window management, database, settings, downloads, permissions, ad blocking, SSL, notifications, session restore, CLI handling
- **Renderer process** (`src/renderer/`): All UI — browser chrome, built-in pages, the unified overlay, the display-capture picker
- **Preload scripts** (`src/preload/`): IPC bridges exposing safe APIs to renderer via `contextBridge`

### Manager Pattern

Every feature is encapsulated in a manager class:

| Manager                  | Location                          | Purpose                                           |
| ------------------------ | --------------------------------- | ------------------------------------------------- |
| `AppWindowManager`       | `src/main/browser/`               | Window lifecycle, multi-window support            |
| `AppWindow`              | `src/main/browser/`               | Single window with tabs and overlays              |
| `Tab`                    | `src/main/browser/`               | Individual tab (WebContentsView)                  |
| `AppMenuManager`         | `src/main/browser/`               | Native application menu (File/Edit/View/…)        |
| `SessionManager`         | `src/main/browser/`               | Persists/restores open windows + tabs on relaunch |
| `UnifiedOverlayManager`  | `src/main/browser/`               | Hosts all overlay panels in one WebContentsView   |
| `NotificationManager`    | `src/main/browser/`               | Web Notification API with per-origin gating       |
| `DatabaseManager`        | `src/main/database/`              | SQLite connection management (normal + private)   |
| `SchemaManager`          | `src/main/database/`              | Database schema versioning                        |
| `DataStoreManager`       | `src/main/database/`              | electron-store key-value wrapper                  |
| `DownloadManager`        | `src/main/browser/`               | Download tracking and control                     |
| `BookmarkManager`        | `src/main/browser/`               | Bookmark CRUD operations                          |
| `BrowsingHistoryManager` | `src/main/browser/`               | Browsing history CRUD                             |
| `FaviconCache`           | `src/main/browser/`               | Local copies of site icons, keyed by host         |
| `PermissionManager`      | `src/main/browser/`               | Site permission policies + prompts                |
| `SettingsEnforcer`       | `src/main/settings/`              | Applies user preferences to sessions              |
| `ReaderModeManager`      | `src/main/browser/`               | Reader mode extraction (@mozilla/readability)     |
| `SSLManager`             | `src/main/browser/`               | Certificate validation + interstitial page        |
| `FindInPageManager`      | `src/main/browser/`               | In-page text search                               |
| `TabDragManager`         | `src/main/browser/`               | Tabs dragged out of a strip: preview, drop target |
| `PopupBlockerManager`    | `src/main/browser/`               | Pop-up site lists + the blocked pop-up record     |
| `SearchEngine`           | `src/main/web/`                   | Selects the active search engine + suggestions    |
| `CLIInstaller`           | `src/main/cli/`                   | Installs `nav0` shim into PATH (macOS/Windows)    |
| UA switcher              | `src/main/browser/ua-switcher.ts` | Strips "Electron/…" from UA + aligns Client Hints |

### Unified overlay system

All the modal-ish UI (command palette, options menu, SSL info, issue report, alerts, basic auth, URL autocomplete dropdown, blocked pop-ups) lives in a single overlay `WebContentsView` per window instead of one renderer per overlay:

- Main process: `src/main/browser/unified-overlay-manager.ts` + handlers in `src/main/browser/overlay-handlers/`
  - `command-k-handler.ts`, `command-o-handler.ts`, `options-menu-handler.ts`, `issue-report-handler.ts`, `ssl-info-handler.ts`, `alert-handler.ts`, `basic-auth-handler.ts`, `url-autocomplete-handler.ts`, `blocked-popups-handler.ts`
- Renderer: `src/renderer/overlay/` with one panel per overlay in `src/renderer/overlay/panels/`

When adding a new overlay, add a handler in `overlay-handlers/`, a panel in `renderer/overlay/panels/`, register it in `unified-overlay-manager.ts` and `renderer/overlay/index.ts`, and wire IPC channels in `app-constants.ts`. You do **not** need a new webpack entry point.

The display-capture picker is the one exception — it's a separate small renderer at `src/renderer/pages/display-capture-picker/` with its own preload (`src/preload/display-capture-picker-preload.ts`) because it has to load synchronously during `desktopCapturer` handling.

### IPC Communication

All IPC channels are defined as string constants in `src/constants/app-constants.ts`:

- `RendererToMainEventsForBrowserIPC` — renderer-initiated browser actions
- `MainToRendererEventsForBrowserIPC` — main process responses to renderer
- `RendererToMainEventsForDataStoreIPC` — data operations (CRUD for bookmarks, history, etc.)
- Plus `ElectronAppEvents` and `WebContentsEvents` for typed Electron event names

Always use these constants for IPC channel names — never hardcode strings.

### Database Architecture

- **Engine**: better-sqlite3 (native SQLite bindings)
- **Dual database**: a persistent DB on disk and a separate **in-memory** DB for private browsing — private data never touches disk
  - On startup, `DatabaseManager` deletes any leftover `private-database.db` from old builds
- **Schemas** defined in `src/main/database/schema/`:
  - `bookmark-schema.ts`
  - `browsing-history-schema.ts`
  - `download-schema.ts`
  - `permission-schema.ts`
  - `favicon-schema.ts` (the favicon cache: built-in pages render only these local copies, never a remote icon URL)
- **Migrations**: `src/main/database/migrations.ts`, run once each by `SchemaManager` and counted in `PRAGMA user_version` — only ever append

### Sessions / partitions

Defined in `PartitionNames` (`src/constants/app-constants.ts`):

- `persist:browsertabs` — the normal browsing session (persisted to `<userData>/Partitions/browsertabs/`)
- `private` — the private window session, intentionally **without** the `persist:` prefix so Chromium keeps it in memory only

Startup also wipes any leftover `<userData>/Partitions/private/` directory from older builds that used a persistent private partition.

### Settings System

- Settings interface: `BrowserSettings` in `src/types/settings-types.ts` (~80+ configurable options)
- Stored via `electron-store` (DataStoreManager)
- Applied centrally through `SettingsEnforcer` which handles:
  - Cookie policies, proxy config, user agent (in concert with `ua-switcher`)
  - Ad blocker toggle, auto-deletion scheduling, popup policy, keyboard shortcuts

### Session restore

`SessionManager` (`src/main/browser/session-manager.ts`) snapshots the open windows + tabs to the `session-state` key in `electron-store` every 60s, when the last normal window closes, and on quit (a quit with no normal window open keeps the last snapshot). Closing the last tab saves nothing. The recently-closed list and closed-windows list are also stored there (`closed-windows` key, `ClosedTabRecord` / `ClosedWindowRecord` types in `app-constants.ts`).

### CLI launch flags

`src/main/cli/cli-args.ts` parses Nav0-specific flags out of `process.argv`:

- `-p`, `--private` — open in a private window
- `-u <url> [<url> …]`, `--url <url> [<url> …]` — open URLs as tabs in a new window

A single-instance lock in `src/main/index.ts` routes subsequent `nav0 …` invocations to the running instance via the `second-instance` event, so `nav0 -u example.com` from a second terminal opens a tab in the existing app rather than spawning a duplicate.

`CLIInstaller` (`src/main/cli/cli-installer.ts`) installs the shim:

- macOS: symlinks `/usr/local/bin/nav0` → the app binary (asks for sudo via AppleScript)
- Windows: drops `nav0.cmd` into `%LocalAppData%\Microsoft\WindowsApps`

## Source Structure

```
src/
├── main/                          # Electron main process
│   ├── index.ts                   # App entry: error handlers, single-instance lock, CLI dispatch
│   ├── test-control-server.ts     # Tiny HTTP server enabled when REMOTE_DEBUGGING_PORT is set (perf tests)
│   ├── browser/                   # Core browser managers
│   │   ├── app-window-manager.ts
│   │   ├── app-window.ts
│   │   ├── app-menu-manager.ts
│   │   ├── tab.ts
│   │   ├── session-manager.ts
│   │   ├── unified-overlay-manager.ts
│   │   ├── notification-manager.ts
│   │   ├── download-manager.ts
│   │   ├── bookmark-manager.ts
│   │   ├── browsing-history-manager.ts
│   │   ├── permission-manager.ts
│   │   ├── reader-mode-manager.ts
│   │   ├── find-in-page-manager.ts
│   │   ├── tab-drag-manager.ts    # Tab dragged out of its strip: preview window, drop onto another window or a new one
│   │   ├── popup-blocker-manager.ts # Pop-up site lists + per-tab record of blocked pop-ups (address-field indicator)
│   │   ├── pdf-disposition.ts     # Keeps PDFs inline; runs inside SettingsEnforcer's onHeadersReceived listener
│   │   ├── ssl-manager.ts
│   │   ├── ssl-warning-page.{ts,html}
│   │   ├── ua-switcher.ts         # Strips "Electron/…" from UA + aligns Client Hints
│   │   ├── utils.ts
│   │   ├── error-page/            # Custom error page shown on navigation failure
│   │   └── overlay-handlers/      # One handler per overlay panel (9 files)
│   ├── cli/                       # CLI flag parsing + PATH installer
│   │   ├── cli-args.ts
│   │   └── cli-installer.ts
│   ├── database/                  # SQLite layer + schemas
│   │   ├── database-manager.ts
│   │   ├── schema-manager.ts
│   │   ├── data-store-manager.ts
│   │   └── schema/
│   ├── settings/                  # Settings enforcement
│   │   └── settings-enforcer.ts
│   ├── web/                       # Search engine configuration
│   │   └── search-engine.ts
│   └── ad-blocker/                # Domain lists, URL patterns, CSS injection
│       └── ad-block-lists.ts
├── renderer/                      # Electron renderer process
│   ├── browser-layout/            # Main browser UI (tabs, nav bar, find-in-page, permission strip, autocomplete, tab dragging in tab-drag.ts)
│   ├── overlay/                   # Unified overlay window
│   │   ├── index.{html,ts,css}
│   │   └── panels/                # One panel per overlay type:
│   │       ├── command-k/
│   │       ├── command-o/
│   │       ├── options-menu/
│   │       ├── issue-report/
│   │       ├── ssl-info/
│   │       ├── alert/             #   alert / confirm / prompt
│   │       ├── basic-auth/
│   │       ├── url-autocomplete/
│   │       └── blocked-popups/
│   ├── pages/                     # Built-in pages
│   │   ├── about/
│   │   ├── bookmarks/
│   │   ├── browser-settings/
│   │   ├── display-capture-picker/  # screen/window picker for getDisplayMedia
│   │   ├── tab-drag-preview/      # the dragged tab drawn under the pointer (no preload; data in the URL fragment)
│   │   ├── downloads/
│   │   ├── history/
│   │   └── new-tab/
│   ├── web-content/               # Web page rendering host
│   ├── common/                    # Shared utilities (api wrappers, formatters, html helpers, file types)
│   ├── assets/                    # Images, icons, logos
│   └── styles/                    # Shared CSS (global.css)
├── preload/                       # IPC bridge scripts
│   ├── internals-api.ts           # DataStoreAPI + BrowserAPI for internal pages and the overlay
│   ├── externals-api.ts           # Externally facing API for web content
│   ├── web-content-preload.ts     # Preload for web-content host
│   └── display-capture-picker-preload.ts  # Preload specific to the picker
├── types/                         # Shared TypeScript interfaces
│   ├── bookmark-record.ts
│   ├── browsing-history-record.ts
│   ├── download-record.ts
│   ├── dialog-types.ts            # alert/confirm/prompt + basic-auth payloads
│   └── settings-types.ts
├── common/                        # Pure code shared by main and renderer
│   └── address-input.ts           # URL-vs-search rule + local-host classifier (Tab.loadURL, suggestion lists, CLI)
└── constants/
    ├── app-constants.ts           # IPC channels, in-app URLs, partition names, data store keys, etc.
    └── data-constants.ts          # Domain → website-category map for bookmarks/history grouping

tests/
└── performance/                   # Puppeteer-based tests
    ├── browser-perf-test.js       # CPU/memory/frame benchmarks (10-50 tabs)
    ├── browser-perf-test-mac.js   # macOS-specific perf harness
    ├── chrome-harness.js          # Chrome baseline used for comparison
    ├── data-consumption-test.js   # Network usage metrics
    └── reports/                   # Generated test reports

.github/workflows/
└── build-electron.yml             # Multi-platform release build
```

Documentation (VitePress site, blog posts, release notes) lives in the separate **nav0-org/website** repo — there is no `docs/` directory in this repo anymore.

## Tech Stack

| Component       | Technology                               | Version |
| --------------- | ---------------------------------------- | ------- |
| Runtime         | Electron                                 | 41.0.0  |
| Language        | TypeScript                               | 5.8.3   |
| Bundler         | Webpack (via @electron-forge)            | —       |
| Build Tool      | Electron Forge                           | 7.10.x  |
| Database        | better-sqlite3                           | 12.9.0  |
| Key-Value Store | electron-store                           | 8.2.0   |
| Reader Mode     | @mozilla/readability                     | 0.6.0   |
| PDF parsing     | pdf-parse                                | 1.1.1   |
| Markdown        | marked                                   | 15.0.11 |
| UUIDs           | uuid                                     | 11.1.0  |
| Promises        | bluebird                                 | 3.7.2   |
| Icons           | Lucide                                   | 0.503.0 |
| Testing         | Puppeteer Core                           | 24.42.x |
| Lint / Format   | ESLint + Stylelint + HTMLHint + Prettier | —       |
| Git hooks       | Husky + lint-staged                      | —       |

## Build & Configuration

### Webpack

- `webpack.main.config.ts` — Main process bundling
- `webpack.renderer.config.ts` — Renderer bundling
- `webpack.rules.ts` — Shared loader rules (includes `@vercel/webpack-asset-relocator-loader` for native modules)
- `webpack.plugins.ts` — Shared plugins (Fork TS Checker for type checking)

### Electron Forge (`forge.config.ts`)

- **Makers**: DMG (macOS), ZIP (macOS), DEB (Linux), RPM (Linux), Squirrel (Windows)
- **Fuses** (`@electron-forge/plugin-fuses`):
  - `RunAsNode` off
  - `EnableCookieEncryption` is **off on macOS** (no Developer ID signing → OSCrypt can't persist its key in the Keychain → users get logged out on next launch) and on everywhere else
  - `EnableNodeOptionsEnvironmentVariable` / `EnableNodeCliInspectArguments` off
  - `EnableEmbeddedAsarIntegrityValidation` + `OnlyLoadAppFromAsar` on
- **ESM Workaround**: `packageAfterPrune` hook rewrites `package.json` `main` from `.webpack/main` to `.webpack/main/index.js` because Electron 35+ uses ESM resolution and rejects the directory form.
- **Native rebuild**: `better-sqlite3` rebuilt via `electron-rebuild`
- **Linux binary name**: lowercase `nav0` (the deb/rpm makers require lowercase).

### Webpack renderer entry points

Defined in `forge.config.ts`. After the overlay consolidation, the entries are:

1. `browser_layout` — main browser chrome
2. `bookmarks`, `browser_settings`, `downloads`, `history`, `new_tab`, `about` — built-in pages
3. `web_content` — host for web pages
4. `overlay` — unified overlay (replaces the old `command_k`, `command_o`, `options_menu`, `permission_prompt`, `issue_report`, `ssl_info`, `find_in_page` entries)
5. `display_capture_picker` — the screen/window source picker
6. `tab_drag_preview` — the dragged tab shown under the pointer while it's out of its strip (no preload)

When adding a new overlay, **do not** add a new entry — register it inside the existing `overlay` entry (see "Unified overlay system" above). New top-level pages still get their own entry.

### TypeScript (`tsconfig.json`)

- Target: ES6
- Module: CommonJS
- Strict: `noImplicitAny: true`

### Linting & formatting

- ESLint: `.eslintrc.json` — `@typescript-eslint/parser`, extends `eslint:recommended`, `@typescript-eslint/recommended`, `plugin:import/recommended`, `plugin:import/electron`, `plugin:import/typescript`, and `prettier` (so format rules don't fight)
- Prettier: `.prettierrc.json` — 100 col, single quotes, semis, trailing commas (es5), LF
- Stylelint: `.stylelintrc.json` — extends `stylelint-config-standard` with most opinionated rules turned off
- HTMLHint: `.htmlhintrc`
- Husky pre-commit hook (`.husky/pre-commit`) runs `npx lint-staged`, which runs the relevant linter + Prettier on staged files (see `lint-staged` block in `package.json`).

## CI/CD

### GitHub Actions (`.github/workflows/`)

- **`build-electron.yml`**: Multi-platform build matrix
  - macOS 15 (x64) + macOS Latest (arm64) → DMG
  - Ubuntu Latest (x64) → DEB + RPM
  - Windows Latest (x64) → EXE
  - Node 24, Python 3.11
  - Trigger: `workflow_dispatch` with optional version override + `prerelease` toggle

Documentation deployment lives in the **nav0-org/website** repo and is not built from this one.

## Design Principles

When contributing to Nav0, always keep these principles in mind:

1. **Privacy-first**: Zero telemetry, zero tracking, zero data collection. Never add analytics, fingerprinting, or any form of user tracking.
2. **Minimal**: Do one thing well — browse the web. No bloat, no AI features in the browser, no social features, no crypto wallets.
3. **Local-only storage**: All user data stays on the device. No cloud sync, no accounts.
4. **Open and auditable**: All code is MIT-licensed and transparent.
5. **Performance-conscious**: Lightweight resource usage. Test impact of changes.

### What Nav0 intentionally does NOT include

- User accounts or cloud sync
- AI assistants or AI-powered features
- News feeds or content recommendations
- Cryptocurrency wallets
- Built-in VPN upsells
- Telemetry or analytics of any kind

## Important Gotchas

### Native Modules (better-sqlite3)

- Requires `electron-rebuild` after install: `npm run rebuild`
- A `postinstall` script does this automatically on `npm install`
- Webpack uses `@vercel/webpack-asset-relocator-loader` in the main process to handle native `.node` bindings
- The `node-loader` handles `.node` file imports

### Electron 35+ ESM Workaround

- `forge.config.ts` has a `packageAfterPrune` hook that rewrites `package.json`'s `main` to `.webpack/main/index.js`
- This is critical for native module loading and main process entry — do not remove

### Cookie encryption fuse (macOS)

- `EnableCookieEncryption` is intentionally disabled on macOS in unsigned builds. Without an Apple Developer ID, OSCrypt can't reliably persist its key in the Keychain, so cookies become unreadable on the next launch and users get logged out. Keep this guarded by `process.platform !== 'darwin'` until the app is properly signed.

### Private browsing data must not hit disk

- Private windows use the **in-memory** SQLite DB (`:memory:`) and a non-persistent Electron session partition (`'private'`, without the `persist:` prefix). Anything you add that writes per-window data needs to honour both — don't shove private-window state into the persistent `electron-store`, and don't open new SQLite tables on the regular `db` for private contexts.

### Dev vs. installed userData

- When `!app.isPackaged`, the userData path is overridden to `<appData>/Nav0 (Dev)` so dev sessions don't clobber the installed app's cookies/history/settings. Anything that hard-codes paths under `app.getPath('userData')` needs to keep working under both.

### User-Agent / Client Hints

- `configureUserAgentFallback()` (`src/main/browser/ua-switcher.ts`) must run **before** any `BrowserWindow` / `WebContentsView` is created — `src/main/index.ts` already does this at the top of the module. Cloudflare Turnstile and similar bot detectors cross-check the UA against the `Sec-CH-UA` headers; this module also rewrites those headers so they line up.

### One webRequest listener per event per session

- Electron keeps a single `webRequest` listener per event per session: registering another replaces the first, silently. `SettingsEnforcer` owns them all: `onBeforeSendHeaders`, `onHeadersReceived` (`applyResponseHeaderPolicy()`, which also runs `pdf-disposition.ts`) and `onBeforeRequest` (ad blocker). Add behaviour inside those listeners; never call `ses.webRequest.on…` anywhere else. Proxy and cookie policy apply to both the normal and the private session.

### Environment Variables

- `NAV0_ISSUE_API_KEY` — Used in webpack renderer config for the in-app issue reporter
- `REMOTE_DEBUGGING_PORT` — When set, `startTestControlServer` exposes a small HTTP API used by the Puppeteer perf tests

### Tabs move between windows with their page running

- Dragging a tab to another window (or out into a new one), the tab context menu's "Move to Another Window" and ⌘O all go through `AppWindowManager.moveTabToWindow()` / `moveTabToNewWindow()`: `AppWindow.detachTab()` lets the `Tab` go without closing its `WebContentsView`, and `AppWindow.adoptTab()` takes it in, re-parents it (`Tab.setParentAppWindow()`) and re-sends its chrome state (`Tab.syncWithChrome()`). History, scroll position, form input and playing media survive; nothing reloads, and nothing is recorded as a closed tab.
- A built-in page's preload reads `--app-window-id` once, so a moved built-in page gets a fresh view for its new window. Web pages never see their window id.
- Focusing a tab's page (`webContents.focus()`) also focuses its window (Electron does that on macOS and Linux; on macOS it switches to the window's Space). So a window a tab leaves picks its next active tab in main without focusing it (`detachTab()` → `activateTab(id, false, false)`, `TAB_CLOSED` with `nextActivatedByMain`), and its page takes focus when the user comes back to the window. Don't let a background window activate a tab with focus.
- Anything that keys per-window state by tab must cope with a tab changing windows (see `PermissionManager.tabMovedToWindow()`). Never between private and normal windows (separate sessions); private windows only reorder.
- On a native Wayland session a window can't learn the global pointer position or place itself, so there is no drag preview and no dropping onto another window there; a drop out of the strip still opens a new window.
- On macOS (normal windows) tabs are dragged with the system's drag session (HTML drag and drop, `draggable` tabs) instead of the pointer-following drag, because only that survives a swipe to another Space or full-screen window: the window a pointer drag starts in leaves the screen and the drag ends. Main broadcasts `TAB_DRAG_ACTIVE` so every normal window's strip accepts the drag (and drops its window-drag areas meanwhile); the strip it's dropped on reports `TAB_DRAG_DROP`; the source strip reports how its drag ended (`TabDragOutcome` in `src/types/tab-drag-types.ts`). The drag carries only a marker format (`TAB_DRAG_MIME_TYPE`), never tab or window ids: pages under the pointer can read it. macOS reports Esc and a drop on nothing alike, so Esc away from the tab's own strip opens it in a new window.

### Single-instance + CLI

- The app holds a single-instance lock. Code that adds new CLI flags should extend `parseCLIArgs` (`src/main/cli/cli-args.ts`) **and** the `second-instance` handler in `src/main/index.ts` so flags work from both the first and subsequent invocations.

## Code Conventions

- Use TypeScript for all new code
- Follow the manager pattern for new features — encapsulate in a dedicated manager class
- Define IPC channels as constants in `app-constants.ts`
- Define data types as interfaces in `src/types/`
- Use the existing database schema pattern when adding new data models
- Keep renderer code separate from main process code — communicate via IPC only
- No inline styles — use CSS files in `src/renderer/` (each module owns its CSS)
- Prefer extending the unified overlay over creating new renderer entry points
- Let Prettier format your files; don't fight the lint hook

## Design System

**Read [`DESIGN.md`](DESIGN.md) before changing any HTML, CSS or DOM-building TypeScript** under `src/renderer/`, or the error and certificate-warning pages in `src/main/browser/`. It is the authoritative reference for tokens, layout patterns, components, iconography and motion.

Hard rules (full details in `DESIGN.md`):

- **Tokens, not literals.** Use the `--n-*` variables in `src/renderer/styles/global.css`. Never hardcode colours; keep spacing on `--spacing-xs/sm/md/lg/xl/xxl`; take radii only from `--n-r-*` (2–8 px). Only switches, radios, dots and rings are fully round.
- **White pages, grey panels.** Every built-in page is `--n-page`. Groups, charts and summaries sit in `--n-grouped` panels with no border or shadow; controls inside a panel are white.
- **Cool grey chrome, connected active tab.** The tab strip is `--n-strip`; the active tab and the toolbar share `--n-toolbar`, with no line between them.
- **Blue means interactive or selected. Red means danger only:** insecure connections, failures and the confirm button of a destructive action. Never red for selection, toggles, rules, tabs or private windows; the `--nav0-red-*` ramp is for the logo.
- **One selection style:** `--n-accent-soft` background, `--n-text-1` text, `--n-accent` icon, for menus, ⌘K, ⌘O, URL autocomplete, the Settings sidebar and filter chips. No anchor bars.
- **Menus, popovers, palettes and dialogs use the frosted material** (`--n-menu-bg` + `backdrop-filter: var(--n-menu-blur)` + `--n-menu-shadow`), solid under `prefers-reduced-transparency`. Elsewhere, shadows come only from the shadow tokens: no coloured glows, no gradients on surfaces.
- **Private windows use the `--n-private-*` tokens** (lavender) plus the "Private" label. Never red, never `--n-danger`.
- **Type:** the system font stack; sizes 11 / 12 / 13 / 14 / 17 / 22 / 28 px; weights 400–700. Page titles are 28 px bold with no rule under them.
- **Mono is for code only:** error codes, hashes, file paths, the user-agent string, and key combos inside prose. Versions, dates, labels and keycaps use the system sans stack.
- **Focus rings on `:focus-visible` only** (`--n-focus-ring`; fields `--n-focus-ring-field`). Nothing outlines on mouse click.
- **Icons via Lucide only:** `<i data-lucide="…">` + `createIcons({ icons })`, 18 px in the toolbar, 16 px in menus, lists on a white page and the address field, 14 px in text buttons; DESIGN.md §6 gives every other size. No raw `<svg>` in the renderer.
- **Reuse the components in `global.css`** (buttons, form controls, cards, badges, keycaps, utilities). Fork into a page-local class only when the design genuinely diverges.
- **No inline styles** in HTML or TS; define a class in the module's CSS.
- **Honour `prefers-reduced-motion`, `prefers-reduced-transparency` and `prefers-contrast`.** Only the tab loader and download progress animate continuously.

If a UI change introduces a new token, utility, or component, add it to `global.css` **and** document it in `DESIGN.md` in the same change. Drift between the two means the docs are wrong — fix them.

## Default Browser Settings

| Category   | Setting        | Default                           |
| ---------- | -------------- | --------------------------------- |
| Search     | Engine         | DuckDuckGo                        |
| Search     | Suggestions    | Disabled                          |
| General    | Spell check    | Off on Linux/Windows, on on macOS |
| Privacy    | Cookie Policy  | Block 3rd-party                   |
| Privacy    | Clear on close | No                                |
| Ad Blocker | Enabled        | Yes                               |
| Ad Blocker | Lists          | EasyList, EasyPrivacy, Peter Lowe |
| Proxy      | Mode           | Direct                            |
| User Agent | Preset         | nav0-browser (custom)             |
| Popups     | Policy         | Smart (limited)                   |

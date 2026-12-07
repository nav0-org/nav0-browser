import { session, ipcMain, app, webContents } from 'electron';
import {
  DataStoreConstants,
  ElectronAppEvents,
  PartitionNames,
  RendererToMainEventsForBrowserIPC,
  MULTI_PART_TLDS,
  STREAMING_SITES,
} from '../../constants/app-constants';
import { DataStoreManager } from '../database/data-store-manager';
import { DatabaseManager } from '../database/database-manager';
import {
  BrowserSettings,
  DEFAULT_BROWSER_SETTINGS,
  USER_AGENT_PRESETS,
} from '../../types/settings-types';
import {
  AD_BLOCK_DOMAINS,
  AD_URL_PATTERNS,
  CAPTCHA_URL_MARKERS,
} from '../ad-blocker/ad-block-lists';
import { applyClientHints, alignUAWithRealChromeVersion } from '../browser/ua-switcher';
import { pageFetchingFavicon } from '../browser/favicon-fetch';
import { FaviconCache } from '../browser/favicon-cache';
import { keepPdfInline } from '../browser/pdf-disposition';

export abstract class SettingsEnforcer {
  private static autoDeleteInterval: ReturnType<typeof setInterval> | null = null;
  private static readonly AUTO_DELETE_CHECK_MS = 6 * 60 * 60 * 1000; // 6 hours

  public static async init() {
    SettingsEnforcer.initIPCHandlers();
    const settings = SettingsEnforcer.getSettings();
    SettingsEnforcer.applyRequestHeaderPolicy(settings);
    SettingsEnforcer.applyResponseHeaderPolicy(settings);
    // Windows open once init() resolves: by then both sessions use the proxy.
    await SettingsEnforcer.applyProxySettings(settings);
    // After the proxy, so a dictionary download goes through it.
    SettingsEnforcer.applySpellCheck(settings);
    SettingsEnforcer.applyUserAgent(settings);
    SettingsEnforcer.applyAdBlocker(settings);
    SettingsEnforcer.startAutoDeleteScheduler(settings);
    SettingsEnforcer.applyDevToolsPolicy(settings);
    SettingsEnforcer.runStartupCleanup(settings);
  }

  // Called from index.ts as it loads, before any session exists. Off macOS,
  // Chromium starts downloading a spell-check dictionary from Google's servers
  // (redirector.gvt1.com) for every session as soon as it's created, whatever
  // setSpellCheckerEnabled() or webPreferences.spellcheck say; only an empty
  // language list stops it. So every session starts with none, and
  // applySpellCheck() gives the browsing sessions theirs once the settings
  // are read and the proxy is in place. macOS uses the system's spell checker
  // and downloads nothing (Electron ignores the language list there).
  public static registerSessionHooks(): void {
    if (process.platform === 'darwin') return;
    app.on(ElectronAppEvents.SESSION_CREATED, (ses) => {
      try {
        ses.setSpellCheckerLanguages([]);
      } catch (e) {
        console.error('Failed to clear spell-check languages:', e);
      }
    });
  }

  // ---- Spell Check ----
  // Off: no checking and, off macOS, no dictionary (so nothing to download).
  // On: off macOS, the dictionary for the app's language, which Chromium
  // downloads once if it doesn't have it. Applies without a restart.
  private static applySpellCheck(settings: BrowserSettings) {
    const enabled = settings.spellCheckEnabled;
    for (const ses of SettingsEnforcer.getBrowsingSessions()) {
      try {
        ses.setSpellCheckerEnabled(enabled);
        if (process.platform !== 'darwin') {
          ses.setSpellCheckerLanguages(enabled ? SettingsEnforcer.spellCheckLanguages(ses) : []);
        }
      } catch (e) {
        console.error('Failed to apply the spell-check setting:', e);
      }
    }
  }

  // The dictionary Chromium would pick by default: the app's language (e.g.
  // en-US), else its base language (fr for fr-CA), else US English.
  private static spellCheckLanguages(ses: Electron.Session): string[] {
    const available = ses.availableSpellCheckerLanguages;
    const find = (code: string) =>
      available.find((language) => language.toLowerCase() === code.toLowerCase());
    const locale = app.getLocale();
    const language = find(locale) || find(locale.split('-')[0]) || find('en-US');
    return language ? [language] : [];
  }

  // ---- DevTools Policy ----
  // When devtools is disabled, close any open devtools across all webContents.
  private static applyDevToolsPolicy(settings: BrowserSettings) {
    if (settings.devToolsEnabled) return;
    for (const wc of webContents.getAllWebContents()) {
      try {
        if (wc.isDevToolsOpened()) {
          wc.closeDevTools();
        }
      } catch {
        /* ignore */
      }
    }
  }

  private static getSettings(): BrowserSettings {
    const stored = DataStoreManager.get(DataStoreConstants.BROWSER_SETTINGS) as BrowserSettings;
    return { ...DEFAULT_BROWSER_SETTINGS, ...stored };
  }

  private static initIPCHandlers() {
    ipcMain.handle(RendererToMainEventsForBrowserIPC.APPLY_SETTINGS, async () => {
      const settings = SettingsEnforcer.getSettings();
      SettingsEnforcer.applyRequestHeaderPolicy(settings);
      SettingsEnforcer.applyResponseHeaderPolicy(settings);
      await SettingsEnforcer.applyProxySettings(settings);
      SettingsEnforcer.applySpellCheck(settings);
      SettingsEnforcer.applyUserAgent(settings);
      SettingsEnforcer.applyAdBlocker(settings);
      SettingsEnforcer.startAutoDeleteScheduler(settings);
      SettingsEnforcer.applyDevToolsPolicy(settings);
      return true;
    });

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.CLEAR_BROWSING_DATA,
      async (
        event,
        options: {
          timeRange: string;
          browsingHistory: boolean;
          downloadHistory: boolean;
          cookiesSiteData: boolean;
          cachedFiles: boolean;
          autofillData: boolean;
          savedPasswords: boolean;
          sitePermissions: boolean;
        }
      ) => {
        return SettingsEnforcer.clearBrowsingData(options);
      }
    );

    ipcMain.handle(RendererToMainEventsForBrowserIPC.GET_COOKIE_COUNT, async () => {
      return SettingsEnforcer.getCookieCount();
    });

    ipcMain.handle(RendererToMainEventsForBrowserIPC.GET_STORAGE_ESTIMATE, async () => {
      return SettingsEnforcer.getStorageEstimate();
    });
  }

  // ---- Request Header Policy ----
  // Single onBeforeSendHeaders listener per browsing/private session. Electron
  // only allows one listener per session, so the three concerns below are
  // consolidated:
  //   1. Cookie stripping when blockAllCookies is on (normal and private
  //      windows alike, like the rest of the cookie policy).
  //   2. SEC-CH-UA Client Hints alignment with the configured User-Agent so
  //      Cloudflare Turnstile (and similar) don't flag the Electron/Chromium
  //      version mismatch. See src/main/browser/ua-switcher.ts.
  //   3. A per-request User-Agent override to a Firefox string for
  //      accounts.google.com, which sidesteps Google's Chromium/Electron
  //      embedded-browser block. Technique borrowed from Min browser:
  //      https://github.com/minbrowser/min/blob/master/main/UASwitcher.js
  private static applyRequestHeaderPolicy(settings: BrowserSettings) {
    const stripCookies = settings.blockAllCookies;
    const preset = SettingsEnforcer.resolveUserAgentPreset(settings);
    // Respect an explicit custom UA — don't override it for Google sign-in.
    const hasCustomUserAgent = preset === 'custom' && !!settings.userAgentCustomValue;

    for (const ses of SettingsEnforcer.getBrowsingSessions()) {
      // Clear any previous listener; Electron only allows one per session.
      ses.webRequest.onBeforeSendHeaders(null);

      ses.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };

        if (stripCookies) {
          delete headers['Cookie'];
          delete headers['cookie'];
        }

        // Align SEC-CH-UA Client Hints with whatever User-Agent is about to
        // go out, so Turnstile's header-consistency check passes.
        applyClientHints(headers);

        // Google sign-in workaround: Google serves a different (Firefox-path)
        // sign-in page when the UA claims Firefox, and that path does not run
        // the Chromium/Electron embedded-browser detection. Override only for
        // accounts.google.com so the rest of the session keeps the user's
        // chosen preset.
        let isGoogleSignIn = false;
        try {
          const host = new URL(details.url).hostname;
          isGoogleSignIn =
            host === 'accounts.google.com' ||
            host.endsWith('.accounts.google.com') ||
            host === 'accounts.youtube.com';
        } catch {
          /* ignore */
        }

        if (isGoogleSignIn && !hasCustomUserAgent) {
          headers['User-Agent'] = SettingsEnforcer.getFirefoxUA();
          // Firefox doesn't send Client Hints — strip every sec-ch-ua* header
          // that applyClientHints just set.
          for (const key of Object.keys(headers)) {
            if (key.toLowerCase().startsWith('sec-ch-ua')) {
              delete headers[key];
            }
          }
        }

        callback({ requestHeaders: headers });
      });
    }
  }

  // Pinned to a recently-released Firefox stable. Bump on each Electron
  // upgrade. Extrapolating a Firefox major from a 2021 baseline drifts ahead
  // of any released build, which trips Google's anomaly detection on the
  // sign-in path.
  private static getFirefoxUA(): string {
    const FX_VERSION = 138;
    if (process.platform === 'win32') {
      return `Mozilla/5.0 (Windows NT 10.0; WOW64; rv:${FX_VERSION}.0) Gecko/20100101 Firefox/${FX_VERSION}.0`;
    }
    if (process.platform === 'darwin') {
      return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:${FX_VERSION}.0) Gecko/20100101 Firefox/${FX_VERSION}.0`;
    }
    return `Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:${FX_VERSION}.0) Gecko/20100101 Firefox/${FX_VERSION}.0`;
  }

  // The sessions web pages load in: normal windows' and private windows'.
  // fromPartition() creates a session on first use and returns that same one
  // from then on, so both are created here, by init(), before any window opens:
  // the policies below are in place before either makes a request.
  private static getBrowsingSessions(): Electron.Session[] {
    return [
      session.fromPartition(PartitionNames.BROWSING),
      session.fromPartition(PartitionNames.PRIVATE),
    ];
  }

  // ---- Response Header Policy ----
  // Electron keeps one webRequest.onHeadersReceived listener per session: each
  // registration replaces the one before. This is the only place Nav0 registers
  // one, so it composes every rule that edits response headers:
  //   1. The cookie policy (cookie jar enforcement): strip Set-Cookie.
  //   2. keepPdfInline(): PDFs show in their tab rather than downloading.
  // Registered again on every settings apply, so the cookie rule follows them.
  private static applyResponseHeaderPolicy(settings: BrowserSettings) {
    for (const ses of SettingsEnforcer.getBrowsingSessions()) {
      ses.webRequest.onHeadersReceived((details, callback) => {
        const original = details.responseHeaders;
        if (!original) {
          callback({});
          return;
        }
        try {
          const headers = keepPdfInline(
            SettingsEnforcer.applyCookiePolicyToResponse(details, original, settings)
          );
          callback(headers === original ? {} : { responseHeaders: headers });
        } catch (e) {
          console.error('Response header policy failed:', e);
          callback({});
        }
      });
    }
  }

  // The response's headers without the Set-Cookie headers the cookie policy
  // refuses, or the same object when it keeps them all.
  private static applyCookiePolicyToResponse(
    details: Electron.OnHeadersReceivedListenerDetails,
    headers: Record<string, string[]>,
    settings: BrowserSettings
  ): Record<string, string[]> {
    const setCookieKeys = Object.keys(headers).filter((key) => key.toLowerCase() === 'set-cookie');
    if (setCookieKeys.length === 0) return headers;
    const withoutSetCookie = () => {
      const stripped = { ...headers };
      for (const key of setCookieKeys) delete stripped[key];
      return stripped;
    };

    if (settings.blockAllCookies) return withoutSetCookie();

    if (
      settings.cookiePolicy !== 'block-all-third-party' &&
      settings.cookiePolicy !== 'block-with-exceptions'
    ) {
      return headers;
    }

    // A top-level navigation is always first-party to itself: the document
    // being loaded *is* the site, so its own Set-Cookie is never a
    // third-party cookie — regardless of which site referred us here. This
    // matters for sign-in redirect chains that hop across origins (e.g. a
    // Google/SSO step lands back on github.com with an accounts.google.com
    // referrer). Without this exemption we'd strip the destination's own
    // session cookie, and the follow-up page (e.g. GitHub's
    // /sessions/two-factor/app) 404s because the pending session is gone.
    // Only sub-resources / sub-frames can legitimately be third-party.
    if (details.resourceType === 'mainFrame') return headers;

    // Determine if this is a third-party request
    const frameUrl = details.frame?.url || details.referrer || '';
    let requestUrl: URL;
    let isThirdParty = false;
    try {
      requestUrl = new URL(details.url);
      if (frameUrl) {
        const frameUrlObj = new URL(frameUrl);
        const requestDomain = SettingsEnforcer.getRegistrableDomain(requestUrl.hostname);
        const frameDomain = SettingsEnforcer.getRegistrableDomain(frameUrlObj.hostname);
        isThirdParty = requestDomain !== frameDomain;
      }
    } catch {
      // If we can't parse, allow it
      return headers;
    }
    if (!isThirdParty) return headers;

    // Check exceptions
    if (settings.cookiePolicy === 'block-with-exceptions') {
      const requestDomain = requestUrl.hostname.toLowerCase();
      const isExempt = settings.cookieExceptions.some((exception) => {
        const exDomain = exception.toLowerCase().trim();
        return requestDomain === exDomain || requestDomain.endsWith('.' + exDomain);
      });
      if (isExempt) return headers;
    }
    // Block third-party cookies
    return withoutSetCookie();
  }

  private static getRegistrableDomain(hostname: string): string {
    const parts = hostname.split('.');
    if (parts.length <= 2) return hostname;
    const lastTwo = parts.slice(-2).join('.');
    if (MULTI_PART_TLDS.has(lastTwo) && parts.length > 2) {
      return parts.slice(-3).join('.');
    }
    return lastTwo;
  }

  // ---- Proxy Settings ----
  // Normal and private windows both go through the configured proxy. Resolves
  // once both sessions use it.
  private static async applyProxySettings(settings: BrowserSettings): Promise<void> {
    const config = SettingsEnforcer.buildProxyConfig(settings);
    if (!config) return;
    await Promise.all(
      SettingsEnforcer.getBrowsingSessions().map((ses) =>
        ses.setProxy(config).catch((e) => console.error('Failed to apply proxy settings:', e))
      )
    );
  }

  // The proxy configuration for the settings, or null to keep the current one
  // (PAC mode with no script URL).
  private static buildProxyConfig(settings: BrowserSettings): Electron.ProxyConfig | null {
    switch (settings.proxyMode) {
      case 'direct':
        return { mode: 'direct' };
      case 'system':
        return { mode: 'system' };
      case 'manual': {
        const proxyRules: string[] = [];
        if (settings.proxyHttpHost && settings.proxyHttpPort) {
          proxyRules.push(`http=${settings.proxyHttpHost}:${settings.proxyHttpPort}`);
        }
        if (settings.proxyHttpsHost && settings.proxyHttpsPort) {
          proxyRules.push(`https=${settings.proxyHttpsHost}:${settings.proxyHttpsPort}`);
        } else if (settings.proxyHttpHost && settings.proxyHttpPort) {
          proxyRules.push(`https=${settings.proxyHttpHost}:${settings.proxyHttpPort}`);
        }
        if (settings.proxySocksHost && settings.proxySocksPort) {
          // `socks=` is Chromium's SOCKS proxy for every scheme the rules above
          // don't cover (all of them when it's the only one). A `socks5=` key
          // isn't in its grammar: Chromium ignores it and connects directly.
          const socksScheme = settings.proxySocksVersion === '4' ? 'socks4' : 'socks5';
          proxyRules.push(
            `socks=${socksScheme}://${settings.proxySocksHost}:${settings.proxySocksPort}`
          );
        }
        return {
          proxyRules: proxyRules.join(';'),
          proxyBypassRules: settings.proxyBypassList || '',
        };
      }
      case 'pac':
        return settings.proxyPacUrl ? { pacScript: settings.proxyPacUrl } : null;
      default:
        return null;
    }
  }

  // ---- User Agent ----
  private static resolveUserAgentPreset(settings: BrowserSettings): string {
    return (
      settings.userAgentPreset ||
      (process.platform === 'darwin'
        ? 'chrome-mac'
        : process.platform === 'linux'
          ? 'chrome-linux'
          : 'chrome-windows')
    );
  }

  private static applyUserAgent(settings: BrowserSettings) {
    const browsingSes = session.fromPartition(PartitionNames.BROWSING);
    const privateSes = session.fromPartition(PartitionNames.PRIVATE);

    const preset = SettingsEnforcer.resolveUserAgentPreset(settings);

    let userAgent: string;

    if (preset === 'custom') {
      userAgent = settings.userAgentCustomValue || '';
      if (!userAgent) return;
    } else {
      userAgent = USER_AGENT_PRESETS[preset]?.value || '';
      if (!userAgent) return;
    }

    // For built-in Chrome/Edge presets, substitute Electron's real Chromium
    // major version into the UA so navigator.userAgent and the unchangeable
    // navigator.userAgentData.brands agree. Turnstile checks both. See
    // ua-switcher.ts:alignUAWithRealChromeVersion for the full rationale.
    // (Custom UAs are user-authored and left untouched.)
    if (preset !== 'custom') {
      userAgent = alignUAWithRealChromeVersion(userAgent);
    }

    const acceptLanguages = 'en-US,en;q=0.9';
    browsingSes.setUserAgent(userAgent, acceptLanguages);
    privateSes.setUserAgent(userAgent, acceptLanguages);

    // Apply to all existing open tabs so the change takes effect immediately
    for (const wc of webContents.getAllWebContents()) {
      const wcSession = wc.session;
      if (wcSession === browsingSes || wcSession === privateSes) {
        wc.setUserAgent(userAgent);
      }
    }
  }

  // ---- Ad-Blocker ----
  private static adBlockDomains: Set<string> = new Set();

  private static applyAdBlocker(settings: BrowserSettings) {
    const browsingSes = session.fromPartition(PartitionNames.BROWSING);
    const privateSes = session.fromPartition(PartitionNames.PRIVATE);

    if (!settings.adBlockerEnabled) {
      browsingSes.webRequest.onBeforeRequest(null);
      privateSes.webRequest.onBeforeRequest(null);
      SettingsEnforcer.adBlockDomains.clear();
      return;
    }

    // Build domain blocklist from comprehensive ad/tracker domains
    SettingsEnforcer.adBlockDomains = new Set(AD_BLOCK_DOMAINS);

    const requestHandler = (
      details: Electron.OnBeforeRequestListenerDetails,
      callback: (response: Electron.CallbackResponse) => void
    ) => {
      const currentSettings = SettingsEnforcer.getSettings();
      if (!currentSettings.adBlockerEnabled) {
        callback({});
        return;
      }

      try {
        const url = new URL(details.url);
        const hostname = url.hostname;

        // Never block interactive captcha / bot-challenge providers. Their
        // scripts, widget iframes and challenge subframes are third-party by
        // nature, so blocking them here would break logins and form
        // submissions with no privacy benefit.
        if (CAPTCHA_URL_MARKERS.some((marker) => details.url.includes(marker))) {
          callback({});
          return;
        }

        // Check allowed sites (per-site disable). A favicon the main process
        // fetches for a page has no frame or referrer: the page stands in.
        const topFrameUrl =
          details.frame?.url ||
          details.referrer ||
          pageFetchingFavicon(details.id, details.url) ||
          '';
        let topHostname = '';
        if (topFrameUrl) {
          try {
            const topUrl = new URL(topFrameUrl);
            topHostname = topUrl.hostname;
            if (
              (currentSettings.adBlockerAllowedSites || []).some((site) => {
                const siteDomain = site.toLowerCase().trim();
                return topHostname === siteDomain || topHostname.endsWith('.' + siteDomain);
              })
            ) {
              callback({});
              return;
            }
          } catch {
            /* ignore */
          }
        }

        // Neither blocklist below may cancel a top-level navigation or a
        // first-party request — both target third-party trackers/ads embedded
        // in other sites, so applying them to a page the user opened directly
        // (or its own assets) breaks the site with no privacy benefit. Some
        // listed domains (e.g. webengage.com) also serve their own website.
        // Registrable-domain match keeps a site's own subdomains first-party.
        const requestDomain = SettingsEnforcer.getRegistrableDomain(hostname);
        const topDomain = topHostname ? SettingsEnforcer.getRegistrableDomain(topHostname) : '';
        const isFirstParty = topDomain !== '' && requestDomain === topDomain;
        if (details.resourceType === 'mainFrame' || isFirstParty) {
          callback({});
          return;
        }

        // Check if hostname matches any blocked domain
        for (const domain of SettingsEnforcer.adBlockDomains) {
          if (hostname === domain || hostname.endsWith('.' + domain)) {
            callback({ cancel: true });
            return;
          }
        }

        // Skip URL-pattern matching for sub-resources of streaming sites.
        // YouTube's videoplayback range requests to *.googlevideo.com carry
        // parameters like `&ad_module=` and ad-rule metadata that match the
        // generic `[?&]ad_` pattern and get canceled, breaking video seeks
        // (especially in private mode, where the in-memory cache is small
        // and seeks to unbuffered positions reliably re-fetch). Domain-level
        // blocking still applies, so video ad networks like imasdk are
        // still blocked.
        if (
          topHostname &&
          STREAMING_SITES.some((site) => topHostname === site || topHostname.endsWith('.' + site))
        ) {
          callback({});
          return;
        }

        // Check URL path patterns for ad-related content
        const urlString = details.url;
        for (const pattern of AD_URL_PATTERNS) {
          if (pattern.test(urlString)) {
            callback({ cancel: true });
            return;
          }
        }
      } catch {
        /* ignore parse errors */
      }

      callback({});
    };

    browsingSes.webRequest.onBeforeRequest(requestHandler);
    privateSes.webRequest.onBeforeRequest(requestHandler);
  }

  // ---- Data Retention & Auto-Deletion ----
  private static startAutoDeleteScheduler(settings: BrowserSettings) {
    if (SettingsEnforcer.autoDeleteInterval) {
      clearInterval(SettingsEnforcer.autoDeleteInterval);
      SettingsEnforcer.autoDeleteInterval = null;
    }

    if (!settings.autoDeleteEnabled) return;

    SettingsEnforcer.autoDeleteInterval = setInterval(() => {
      SettingsEnforcer.runAutoDelete();
    }, SettingsEnforcer.AUTO_DELETE_CHECK_MS);
  }

  private static async runStartupCleanup(settings: BrowserSettings) {
    // Handle "clear on close" that may not have run (crash recovery)
    if (settings.clearHistoryOnClose) {
      await SettingsEnforcer.clearAllHistory();
    }
    if (settings.clearCookiesOnClose) {
      await SettingsEnforcer.clearAllCookies();
    }
    if (settings.clearCacheOnClose) {
      await SettingsEnforcer.clearAllCache();
    }

    // Run auto-delete on startup
    if (settings.autoDeleteEnabled) {
      await SettingsEnforcer.runAutoDelete();
    }
  }

  private static async runAutoDelete() {
    const settings = SettingsEnforcer.getSettings();
    if (!settings.autoDeleteEnabled) return;

    const db = DatabaseManager.getDatabase(false);
    const now = Date.now();

    // Browsing history
    if (settings.retentionBrowsingHistory !== 'never') {
      const days = parseInt(settings.retentionBrowsingHistory);
      if (!isNaN(days)) {
        const cutoff = new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
        db.prepare('DELETE FROM browsingHistory WHERE createdDate < ?').run(cutoff);
        FaviconCache.prune(db);
      }
    }

    // Download history
    if (settings.retentionDownloadHistory !== 'never') {
      const days = parseInt(settings.retentionDownloadHistory);
      if (!isNaN(days)) {
        const cutoff = new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
        db.prepare('DELETE FROM download WHERE createdDate < ?').run(cutoff);
      }
    }

    // Cookies & site data
    if (settings.retentionCookiesSiteData !== 'never') {
      const days = parseInt(settings.retentionCookiesSiteData);
      if (!isNaN(days)) {
        const ses = session.fromPartition(PartitionNames.BROWSING);
        const cookies = await ses.cookies.get({});
        const cutoff = now / 1000 - days * 24 * 60 * 60;
        for (const cookie of cookies) {
          if (cookie.expirationDate && cookie.expirationDate < cutoff) {
            try {
              const url = `${cookie.secure ? 'https' : 'http'}://${cookie.domain?.replace(/^\./, '')}${cookie.path || '/'}`;
              await ses.cookies.remove(url, cookie.name);
            } catch {
              /* ignore */
            }
          }
        }
      }
    }

    // Cached files
    if (settings.retentionCachedFiles !== 'never') {
      const days = parseInt(settings.retentionCachedFiles);
      if (!isNaN(days) && days <= 1) {
        await SettingsEnforcer.clearAllCache();
      }
    }
  }

  private static async clearBrowsingData(options: {
    timeRange: string;
    browsingHistory: boolean;
    downloadHistory: boolean;
    cookiesSiteData: boolean;
    cachedFiles: boolean;
    autofillData: boolean;
    savedPasswords: boolean;
    sitePermissions: boolean;
  }): Promise<{ success: boolean; message: string }> {
    const db = DatabaseManager.getDatabase(false);
    const now = Date.now();
    let cutoff: string | null = null;

    switch (options.timeRange) {
      case 'last-hour':
        cutoff = new Date(now - 60 * 60 * 1000).toISOString();
        break;
      case 'last-24h':
        cutoff = new Date(now - 24 * 60 * 60 * 1000).toISOString();
        break;
      case 'last-7d':
        cutoff = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
        break;
      case 'last-30d':
        cutoff = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
        break;
      case 'all-time':
      default:
        cutoff = null;
        break;
    }

    let deletedCount = 0;

    if (options.browsingHistory) {
      if (cutoff) {
        const result = db.prepare('DELETE FROM browsingHistory WHERE createdDate >= ?').run(cutoff);
        deletedCount += result.changes;
      } else {
        const result = db.prepare('DELETE FROM browsingHistory').run();
        deletedCount += result.changes;
      }
      FaviconCache.prune(db);
    }

    if (options.downloadHistory) {
      if (cutoff) {
        const result = db.prepare('DELETE FROM download WHERE createdDate >= ?').run(cutoff);
        deletedCount += result.changes;
      } else {
        const result = db.prepare('DELETE FROM download').run();
        deletedCount += result.changes;
      }
    }

    if (options.cookiesSiteData) {
      await SettingsEnforcer.clearAllCookies();
    }

    if (options.cachedFiles) {
      await SettingsEnforcer.clearAllCache();
    }

    return { success: true, message: `Cleared ${deletedCount} records` };
  }

  private static async clearAllHistory() {
    try {
      const db = DatabaseManager.getDatabase(false);
      db.prepare('DELETE FROM browsingHistory').run();
      FaviconCache.prune(db);
    } catch (e) {
      console.error('Failed to clear history:', e);
    }
  }

  private static async clearAllCookies() {
    try {
      const ses = session.fromPartition(PartitionNames.BROWSING);
      await ses.clearStorageData({ storages: ['cookies', 'localstorage'] });
    } catch (e) {
      console.error('Failed to clear cookies:', e);
    }
  }

  private static async clearAllCache() {
    try {
      const ses = session.fromPartition(PartitionNames.BROWSING);
      await ses.clearCache();
      await ses.clearCodeCaches({});
    } catch (e) {
      console.error('Failed to clear cache:', e);
    }
  }

  private static async getCookieCount(): Promise<{ count: number }> {
    try {
      const ses = session.fromPartition(PartitionNames.BROWSING);
      const cookies = await ses.cookies.get({});
      return { count: cookies.length };
    } catch {
      return { count: 0 };
    }
  }

  private static async getStorageEstimate(): Promise<{ bytes: number }> {
    try {
      const ses = session.fromPartition(PartitionNames.BROWSING);
      const cookies = await ses.cookies.get({});
      // Rough estimate: ~200 bytes per cookie + cache estimate
      const cookieBytes = cookies.length * 200;
      return { bytes: cookieBytes };
    } catch {
      return { bytes: 0 };
    }
  }

  // Called on graceful shutdown
  public static async onBeforeQuit() {
    const settings = SettingsEnforcer.getSettings();
    if (settings.clearHistoryOnClose) {
      await SettingsEnforcer.clearAllHistory();
    }
    if (settings.clearCookiesOnClose) {
      await SettingsEnforcer.clearAllCookies();
    }
    if (settings.clearCacheOnClose) {
      await SettingsEnforcer.clearAllCache();
    }
  }
}

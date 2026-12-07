import { app, BrowserWindow, session, WebContents } from 'electron';
import path from 'path';
import { v4 as uuid } from 'uuid';
import { Tab } from './tab';
import {
  AppConstants,
  ClosedTabRecord,
  InAppUrls,
  MainToRendererEventsForBrowserIPC,
  PartitionNames,
} from '../../constants/app-constants';
import { DatabaseManager } from '../database/database-manager';
import { DownloadManager } from './download-manager';
import { PermissionManager } from './permission-manager';
import { NotificationManager } from './notification-manager';
import { FindInPageManager } from './find-in-page-manager';
import { UnifiedOverlayManager, OverlayType } from './unified-overlay-manager';
import { UrlAutocompleteHandler } from './overlay-handlers/url-autocomplete-handler';
import { SSLManager } from './ssl-manager';
import { ZoomManager } from './zoom-manager';
import { PopupBlockerManager } from './popup-blocker-manager';
import type { BlockedPopupsPanelData } from '../../types/blocked-popup-types';
import { TabSwitchManager } from './tab-switch-manager';
import type { Database as DB } from 'better-sqlite3';
import type {
  BasicAuthCreds,
  BasicAuthRequest,
  DialogRequest,
  DialogResponse,
} from '../../types/dialog-types';

export interface PermissionPromptData {
  requestId: string;
  tabId?: string;
  origin: string;
  permissions: Array<{ type: string; label: string; icon: string }>;
  isSecure: boolean;
  isPrivate: boolean;
  faviconUrl: string | null;
  isInsecureBlocked: boolean;
  isFloodBlocked: boolean;
  // Whether Always Allow and Always Deny are offered. Not for screen sharing,
  // whose grants are never kept.
  canRemember: boolean;
}

export interface AppWindowOptions {
  // Where the window opens, not maximized: a tab dragged out of a window opens
  // in a window of that window's size, where it was dropped. Without it the
  // window fills the screen.
  bounds?: Electron.Rectangle;
  // The window's first tab instead of a New Tab page: a tab moving in from
  // another window with its page, taken from there once this window's chrome
  // has loaded. Null if the tab has gone by then (closed, or its window
  // closed): the window opens on the New Tab page.
  firstTab?: () => Tab | null;
}

export class AppWindow {
  public readonly id: string = uuid();
  private browserWindowInstance: BrowserWindow | null = null;
  private tabs: Map<string, Tab>;
  private activeTabId: string | null;
  public isPrivate = false;
  private partitionSetting: string;
  private unifiedOverlayManager: UnifiedOverlayManager | null = null;
  private overlayInitPromise: Promise<void>;
  private urlAutocompleteBounds: { x: number; y: number; width: number; height: number } | null =
    null;
  private findInPageManager: FindInPageManager | null = null;
  private tabSwitchManager: TabSwitchManager = new TabSwitchManager((index) =>
    this.activateTabByIndex(index)
  );
  private findInPageState: Map<string, { searchText: string }> = new Map(); // per-tab find state
  private permissionPrompts: Map<string, PermissionPromptData> = new Map(); // per-tab permission data
  private pendingDialogs: Map<string, (response: DialogResponse) => void> = new Map();
  private pendingBasicAuth: Map<string, (creds: BasicAuthCreds | null) => void> = new Map();
  private database: DB;
  private readyPromise: Promise<void>;
  private resolveReady: () => void;
  private _desiredFullScreen = false;
  private options: AppWindowOptions;
  private focusPageOnReturnPending = false;
  // Long enough for the click that brings a window back to focus what it hit.
  private static readonly FOCUS_ON_RETURN_DELAY_MS = 100;

  constructor(isPrivate = false, database: DB, options: AppWindowOptions = {}) {
    this.isPrivate = isPrivate;
    this.database = database;
    this.options = options;
    this.tabs = new Map();
    this.activeTabId = null;
    this.readyPromise = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });
    this.init();
  }

  private init() {
    if (this.isPrivate) {
      this.partitionSetting = PartitionNames.PRIVATE;
    } else {
      this.partitionSetting = PartitionNames.BROWSING;
    }
    PermissionManager.setupSession(this.partitionSetting);
    const isMac = process.platform === 'darwin';
    const isWindows = process.platform === 'win32';
    const isLinux = process.platform === 'linux';

    // A right-to-left macOS UI language mirrors the title bar, which moves the
    // native window buttons to the right end of the tab strip. AppKit follows
    // the app's chosen localization, which app.getLocale() reports.
    const isTitleBarRtl = isMac && ['ar', 'fa', 'he', 'ur'].includes(app.getLocale().split('-')[0]);
    const { bounds } = this.options;
    const fillScreen = !bounds;

    // Every platform opens in a normal window that fills the screen (zoomed on
    // macOS, maximized on Linux and Windows), never in true fullscreen: that
    // would hide the window manager's own panels (top/bottom bars, taskbar)
    // and, on macOS, the menu bar and the native window buttons.
    this.browserWindowInstance = new BrowserWindow({
      width: bounds?.width ?? 1200,
      height: bounds?.height ?? 800,
      ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
      show: false,
      title: AppConstants.APP_NAME,
      icon:
        process.platform === 'linux'
          ? path.join(app.getAppPath(), 'src/renderer/assets/logo.png')
          : undefined,
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      // Chromium-drawn minimize/maximize/close buttons for the frameless
      // window. Electron supports this Window Controls Overlay on Linux since
      // v30.2 (electron/electron#41769) — without it, a 'hidden' title bar on
      // Linux shows no window controls at all. Colours mirror the tab strip's
      // tokens (--n-strip / --n-text-2, or the lavender --n-private-strip /
      // --n-private-text) so the overlay reads as part of the 40 px strip.
      ...(isWindows || isLinux
        ? {
            titleBarOverlay: {
              color: this.isPrivate ? '#e4def4' : '#e6e6e9',
              symbolColor: this.isPrivate ? '#3f3a52' : '#424245',
              height: 40,
            },
          }
        : {}),
      // Centres the native buttons (14 × 16, 20 px apart) at x 20 / 40 / 60
      // and y 23: the middle of the 34 px tab row in the 40 px strip, where
      // the drawn fullscreen cluster sits too.
      trafficLightPosition: isMac ? { x: 13, y: 15 } : undefined,
      webPreferences: {
        preload: BROWSER_LAYOUT_PRELOAD_WEBPACK_ENTRY,
        nodeIntegration: false,
        contextIsolation: true,
        additionalArguments: [
          `--app-window-id=${this.id}`,
          `--is-private=${this.isPrivate}`,
          `--platform=${process.platform}`,
          `--titlebar-rtl=${isTitleBarRtl}`,
        ],
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        partition: this.partitionSetting,
      },
    });

    // Fill the screen on Linux/Windows without going into true fullscreen, so
    // the system top/bottom bars (and taskbar) stay visible. Some X11 window
    // managers ignore maximization hints while the window is still unmapped
    // (electron/electron#1418, #45815), so this is re-asserted after show().
    if (fillScreen && (isLinux || isWindows)) {
      this.browserWindowInstance.maximize();
    }

    this.overlayInitPromise = new Promise<void>((resolve) => {
      setTimeout(() => {
        // The window may have closed already, with no overlay yet to close
        // ('closed' below): one made now would never be closed. Callers waiting
        // for it belong to the closed window and keep waiting.
        if (!this.browserWindowInstance) return;
        this.unifiedOverlayManager = new UnifiedOverlayManager(
          this.id,
          this.isPrivate,
          this.partitionSetting
        );
        this.unifiedOverlayManager.setOnVisibilityChange((type, visible) => {
          this.browserWindowInstance?.webContents.send(
            MainToRendererEventsForBrowserIPC.OVERLAY_VISIBILITY_CHANGED,
            { type, visible }
          );
        });
        resolve();
      }, 500);
    });
    this.findInPageManager = new FindInPageManager(this.id);
    this.findInPageManager.setBrowserWindow(this.browserWindowInstance);

    this.browserWindowInstance.loadURL(BROWSER_LAYOUT_WEBPACK_ENTRY);

    this.browserWindowInstance.webContents.setWindowOpenHandler(({ url }) => {
      return { action: 'deny' };
    });

    // Chrome-style zoom shortcuts (Cmd/Ctrl +/-/0) also fire when focus is on
    // the browser chrome (e.g. the URL bar) rather than the page — apply them
    // to the active tab so zooming works regardless of where focus sits.
    this.browserWindowInstance.webContents.on('before-input-event', (event, input) => {
      // Alt+<digits> tab switching also needs to work while the chrome (URL bar,
      // new-tab page, …) holds focus, so feed events here too.
      if (this.tabSwitchManager.handleInput(input)) {
        event.preventDefault();
        return;
      }
      const action = ZoomManager.matchShortcut(input);
      if (!action) return;
      event.preventDefault();
      if (action === 'in') this.zoomInActiveTab();
      else if (action === 'out') this.zoomOutActiveTab();
      else this.resetZoomActiveTab();
    });

    this.browserWindowInstance.on('closed', () => {
      this.tabSwitchManager.dispose();
      // Resolve any outstanding dialogs / auth prompts so awaiting callers don't hang
      for (const [, resolve] of this.pendingDialogs) resolve({ confirmed: false });
      this.pendingDialogs.clear();
      for (const [, callback] of this.pendingBasicAuth) callback(null);
      this.pendingBasicAuth.clear();
      // The overlay's page would otherwise outlive the window (a private
      // window's keeping a renderer of the private session running).
      this.unifiedOverlayManager?.destroy();
      this.browserWindowInstance = null;
    });

    // When fullscreen ends, resize all views. The window manager restores the
    // pre-fullscreen bounds itself (every window starts windowed); forcing
    // bounds here would shrink a maximized window every time fullscreen ends
    // (⌃⌘F, F11 or leaving HTML5 video fullscreen).
    this.browserWindowInstance.on('leave-full-screen', () => {
      this._desiredFullScreen = false;
      this.handleResizing();
      this.browserWindowInstance?.webContents.send(
        MainToRendererEventsForBrowserIPC.FULLSCREEN_CHANGED,
        { isFullScreen: false }
      );
    });

    this.browserWindowInstance.on('enter-full-screen', () => {
      this._desiredFullScreen = true;
      this.handleResizing();
      this.browserWindowInstance?.webContents.send(
        MainToRendererEventsForBrowserIPC.FULLSCREEN_CHANGED,
        { isFullScreen: true }
      );
    });

    this.browserWindowInstance.webContents.on('did-finish-load', async () => {
      // Taken once: a reload of the chrome gets a New Tab page.
      const movedTab = this.options.firstTab?.() ?? null;
      this.options.firstTab = undefined;
      if (movedTab) {
        await this.adoptTab(movedTab);
      } else {
        const firstTab = await this.createTab(InAppUrls.NEW_TAB);
        this.activateTab(firstTab.getId());

        this.browserWindowInstance.webContents.send(
          MainToRendererEventsForBrowserIPC.NEW_TAB_CREATED,
          {
            id: firstTab.id,
            title: firstTab.getTitle(),
            url: firstTab.getUrl(),
          }
        );
      }
      this.resolveReady();
      // Zoom on macOS while the window is still hidden: maximize() shows a
      // hidden window, so calling it any earlier would show the window before
      // the chrome has loaded. Zooming (rather than sizing the window to the
      // screen) leaves the 1200 × 800 frame for the zoom button to return to.
      if (fillScreen && isMac) {
        this.browserWindowInstance?.maximize();
      }
      this.browserWindowInstance?.show();
      // Re-assert maximization now that the window is mapped. X11 window
      // managers (e.g. Muffin on Linux Mint) may ignore the maximize() issued
      // while the window was still hidden, which left a small floating window.
      if (fillScreen && isLinux) {
        this.browserWindowInstance?.maximize();
      }
      // Showing the window makes it key. When no view is first responder by
      // then (the tab's view was focused while the window was hidden), macOS
      // focuses the first control in the chrome, the + button, as if Tab had
      // been pressed: it shows its ring and typing goes nowhere. Focus where
      // the user will type instead: now, and again when the window becomes
      // key if it isn't yet (the app may still be activating).
      this.focusForTyping(!!movedTab);
      if (!this.browserWindowInstance?.isFocused()) {
        this.browserWindowInstance?.once('focus', () => this.focusForTyping(!!movedTab));
      }
    });

    // this.browserWindowInstance.webContents.openDevTools({mode : 'detach'});
    this.browserWindowInstance.on('resize', this.handleResizing.bind(this));
  }

  /**
   * Tear down every tab's WebContentsView. Inactive tabs are not children of
   * the BrowserWindow's contentView (activateTab removes the previous view on
   * tab switch), so their WebContents wouldn't otherwise be destroyed when the
   * window closes — they'd keep running, holding open WebSockets and playing
   * audio (e.g. WhatsApp Web message pings). Call this from every window-close
   * path before the BrowserWindow is destroyed.
   */
  public destroyAllTabs(): void {
    for (const [id, tab] of this.tabs) {
      try {
        tab.finalizePageTime();
      } catch {
        /* best-effort */
      }
      tab.clearPendingTimers();
      PermissionManager.clearSessionPermissionsForTab(id);
      const view = tab.getWebContentsViewInstance();
      if (!view) continue;
      try {
        NotificationManager.clearNotificationsForWebContents(view.webContents.id);
      } catch {
        /* best-effort */
      }
      try {
        view.webContents.removeAllListeners();
        view.removeAllListeners();
        if (!view.webContents.isDestroyed()) {
          view.webContents.close();
        }
      } catch {
        /* best-effort */
      }
    }
  }

  public closeWindow(clearSession: boolean) {
    for (const tab of this.tabs.values()) {
      tab.clearPendingTimers();
    }
    if (clearSession) {
      AppWindow.clearPrivateSession();
    }
    this.browserWindowInstance.close();
  }

  /**
   * Wipe every trace of the private session. Called when the last private
   * window closes (or when the app quits with private windows still open).
   * Both the Electron session partition and the SQLite private db are
   * in-memory, so this resets RAM-resident state — there is nothing on disk
   * to remove. `closeAllConnections` actively tears down any sockets the
   * session still owns, and `closePrivateDatabase()` drops the in-memory db
   * so the next private sitting starts empty.
   */
  public static clearPrivateSession(): void {
    // Private downloads end with the session, as in Chrome and Firefox: their
    // records go with the private db, and their partial files shouldn't stay.
    try {
      DownloadManager.cancelPrivateDownloads();
    } catch (e) {
      console.error('Failed to cancel private downloads:', e);
    }
    PermissionManager.clearMemoryPermissions();
    try {
      const privateSession = session.fromPartition(PartitionNames.PRIVATE);
      privateSession?.closeAllConnections();
      privateSession?.clearAuthCache();
      privateSession?.clearHostResolverCache();
      privateSession?.clearCache();
      privateSession?.clearCodeCaches({});
      privateSession?.clearSharedDictionaryCache();
      privateSession?.clearStorageData();
      privateSession?.clearData();
    } catch (e) {
      console.error('Failed to clear private session:', e);
    }
    try {
      DatabaseManager.closePrivateDatabase();
    } catch (e) {
      console.error('Failed to reset private database:', e);
    }
  }

  public getViewBounds(): { x: number; y: number; width: number; height: number } | null {
    if (this.browserWindowInstance) {
      return this.browserWindowInstance.getBounds();
    }
    return null;
  }

  // --- Unified overlay view management ---

  private ensureOverlayViewAdded(): void {
    if (!this.unifiedOverlayManager || !this.browserWindowInstance) return;
    const overlayView = this.unifiedOverlayManager.getWebContentsViewInstance();
    if (!this.browserWindowInstance.contentView.children.includes(overlayView)) {
      overlayView.setBounds(this.computeOverlayBounds());
      this.browserWindowInstance.contentView.addChildView(overlayView);
    } else {
      overlayView.setBounds(this.computeOverlayBounds());
    }
  }

  private computeOverlayBounds(): { x: number; y: number; width: number; height: number } {
    if (!this.browserWindowInstance) return { x: 0, y: 0, width: 0, height: 0 };
    const parentBounds = this.browserWindowInstance.contentView.getBounds();
    // If url-autocomplete is the only visible overlay, restrict bounds to its region
    // (the dropdown plus its shadow room: 6 px above, up to the toolbar's bottom
    // line, 60 px either side and 84 px below) so the rest of the window
    // (including the URL input) keeps receiving mouse events.
    if (
      this.unifiedOverlayManager &&
      this.unifiedOverlayManager.isVisible('url-autocomplete') &&
      this.urlAutocompleteBounds
    ) {
      const otherVisible = (
        [
          'command-k',
          'command-o',
          'options-menu',
          'issue-report',
          'ssl-info',
          'alert',
          'basic-auth',
          'blocked-popups',
        ] as const
      ).some((t) => this.unifiedOverlayManager!.isVisible(t));
      if (!otherVisible) {
        return UrlAutocompleteHandler.getViewBounds(this.urlAutocompleteBounds, parentBounds);
      }
    }
    return parentBounds;
  }

  private removeOverlayViewIfEmpty(): void {
    if (!this.unifiedOverlayManager || !this.browserWindowInstance) return;
    if (!this.unifiedOverlayManager.hasAnyVisible()) {
      const overlayView = this.unifiedOverlayManager.getWebContentsViewInstance();
      if (this.browserWindowInstance.contentView.children.includes(overlayView)) {
        this.browserWindowInstance.contentView.removeChildView(overlayView);
      }
    }
  }

  private getYOffset(): number {
    // Tab strip 40 + toolbar 44, then the permission strip (51) and find bar (44) when shown.
    return 84 + (this.permissionStripVisible ? 51 : 0) + (this.isFindInPageVisible() ? 44 : 0);
  }

  private resizeActiveTab(): void {
    if (!this.browserWindowInstance || !this.getActiveTab()) return;
    const parentBounds = this.browserWindowInstance.contentView.getBounds();
    const yOffset = this.getYOffset();
    this.getActiveTab()
      .getWebContentsViewInstance()
      ?.setBounds({
        x: 0,
        y: yOffset,
        width: parentBounds.width,
        height: parentBounds.height - yOffset,
      });
  }

  private handleResizing() {
    if (!this.browserWindowInstance) return;
    const parentBounds = this.browserWindowInstance.contentView.getBounds();
    const yOffset = this.getYOffset();

    // Resize active tab
    if (this.getActiveTab()) {
      this.getActiveTab()
        .getWebContentsViewInstance()
        ?.setBounds({
          x: 0,
          y: yOffset,
          width: parentBounds.width,
          height: parentBounds.height - yOffset,
        });
    }

    // Resize unified overlay if visible
    if (this.unifiedOverlayManager && this.unifiedOverlayManager.hasAnyVisible()) {
      const overlayView = this.unifiedOverlayManager.getWebContentsViewInstance();
      if (this.browserWindowInstance.contentView.children.includes(overlayView)) {
        overlayView.setBounds(this.computeOverlayBounds());
      }
    }
  }

  async createTab(url: string, activateNewTab = true, openerTabId?: string): Promise<Tab> {
    const tab = new Tab(this, url, this.partitionSetting);
    const index = this.insertTab(tab, openerTabId);

    this.browserWindowInstance?.webContents.send(
      MainToRendererEventsForBrowserIPC.NEW_TAB_CREATED,
      {
        id: tab.id,
        title: tab.getTitle(),
        url: tab.getUrl(),
        index,
      }
    );

    if (activateNewTab) {
      await tab.whenReady();
      this.activateTab(tab.getId(), true);
    }

    return tab;
  }

  // Inserts a freshly created tab into the ordered tab Map and returns its final
  // index. When openerTabId is given — i.e. the tab was spawned from an existing
  // page (a _blank link, window.open, or the "open link in new tab" context
  // menu) — the new tab is placed directly after its opener, like Chrome,
  // instead of at the end of the strip. Without an opener (Ctrl+T, the app menu,
  // the command palette, session restore, …) it appends as before. New tabs are
  // always unpinned, so the insertion point is clamped to the unpinned region to
  // keep pinned tabs grouped at the front.
  private insertTab(tab: Tab, openerTabId?: string): number {
    const entries = Array.from(this.tabs.entries());
    const openerIndex = openerTabId ? entries.findIndex(([id]) => id === openerTabId) : -1;

    if (openerIndex === -1) {
      this.tabs.set(tab.getId(), tab);
      return entries.length;
    }

    const firstUnpinnedIndex = entries.findIndex(([, t]) => !t.getIsPinned());
    const unpinnedStart = firstUnpinnedIndex === -1 ? entries.length : firstUnpinnedIndex;
    const insertIndex = Math.max(openerIndex + 1, unpinnedStart);

    entries.splice(insertIndex, 0, [tab.getId(), tab]);
    this.tabs = new Map(entries);
    return insertIndex;
  }

  createSuspendedTab(url: string, title: string, faviconUrl: string | null = null): Tab {
    const tab = new Tab(this, url, this.partitionSetting, { suspended: true, title, faviconUrl });
    this.tabs.set(tab.getId(), tab);

    // It loads only when activated: until then the strip shows the icon it was
    // restored with.
    this.browserWindowInstance?.webContents.send(
      MainToRendererEventsForBrowserIPC.NEW_TAB_CREATED,
      {
        id: tab.id,
        title: tab.getTitle(),
        url: tab.getUrl(),
        faviconUrl: tab.getFaviconUrl(),
      }
    );

    return tab;
  }

  closeTab(id: string, isUserInitiated = true): ClosedTabRecord | null {
    const tab = this.tabs.get(id);
    let closedRecord: ClosedTabRecord | null = null;
    if (tab) {
      if (!this.isPrivate) {
        const url = tab.getUrl();
        if (url && !url.startsWith(InAppUrls.PREFIX) && url !== '') {
          closedRecord = {
            url,
            title: tab.getTitle(),
            faviconUrl: tab.getFaviconUrl(),
            closedAt: Date.now(),
          };
        }
      }
      tab.finalizePageTime();
      tab.clearPendingTimers();
      PermissionManager.clearSessionPermissionsForTab(id);
      // Clean up notifications for this tab's webContents (a page that closed
      // its own tab has taken its webContents with it: see Tab)
      const tabView = tab.getWebContentsViewInstance();
      if (tabView?.webContents) {
        NotificationManager.clearNotificationsForWebContents(tabView.webContents.id);
      }
      // Clean up per-tab strip state. The find bar belongs to its tab: it goes
      // with it, or it would stay over the next tab, searching a page that's gone.
      this.findInPageState.delete(id);
      if (id === this.activeTabId && this.isFindInPageVisible()) this.findInPageManager.hide();
      this.permissionPrompts.delete(id);
      if (id === this.blockedPopupsTabId) this.hideBlockedPopupsOverlay();
      const view = tab.getWebContentsViewInstance();
      if (view) {
        view.webContents?.removeAllListeners();
        view.removeAllListeners();
        view.webContents?.close();
      }
    }
    this.tabs.delete(id);
    if (this.activeTabId === id) {
      this.activeTabId = null;
    }
    this.browserWindowInstance?.webContents.send(MainToRendererEventsForBrowserIPC.TAB_CLOSED, {
      id: id,
    });
    return closedRecord;
  }

  // focusPage false leaves focus alone: focusing a page's webContents also
  // focuses its window (Electron does that on macOS and Linux, Chromium on
  // Windows), which on macOS switches to the window's Space.
  async activateTab(id: string, isUserInitiated = true, focusPage = true): Promise<void> {
    // A tab that has already closed (a request that crossed its close, or a
    // stale ⌘O entry) changes nothing: the current tab stays on screen.
    if (!this.tabs.has(id)) return;
    // A tab switch closes the ⋮ menu: the new tab's view would otherwise stack
    // over the menu and hide it while it still counts as open (its overlay
    // eating the next click, and ⋮ staying pressed). Covers menu items that
    // open a tab and keyboard switches alike.
    this.hideOptionsMenuOverlay();
    // The blocked pop-ups panel belongs to the tab it was opened for, and the
    // new tab's view would stack over it too.
    this.hideBlockedPopupsOverlay();
    // Save current find-in-page state before switching
    if (this.isFindInPageVisible() && this.activeTabId) {
      this.findInPageState.set(this.activeTabId, {
        searchText: this.findInPageManager.getLastSearchText(),
      });
      this.findInPageManager.hide();
    }
    if (this.permissionStripVisible) {
      this.permissionStripVisible = false;
      this.browserWindowInstance?.webContents.send(
        MainToRendererEventsForBrowserIPC.HIDE_PERMISSION_STRIP
      );
    }

    if (this.activeTabId && this.getActiveTab()) {
      const prevTab = this.getActiveTab();
      prevTab.pauseActiveTime();
      const prevView = prevTab.getWebContentsViewInstance();
      if (prevView) {
        this.browserWindowInstance.contentView.removeChildView(prevView);
      }
    }
    if (this.tabs.has(id)) {
      this.activeTabId = id;
      const tab = this.getActiveTab();

      // Unsuspend hibernated tabs on activation
      if (tab.getIsSuspended()) {
        await tab.unsuspend();
      }
      tab.updateLastActivatedAt();
      tab.resumeActiveTime();

      // Restore per-tab strip state for the new tab BEFORE calculating offset
      const findState = this.findInPageState.get(id);
      if (findState) {
        if (tab && tab.getWebContentsViewInstance()) {
          this.findInPageManager.setActiveTabWebContents(
            tab.getWebContentsViewInstance().webContents
          );
        }
        this.findInPageManager.show(findState.searchText);
      }
      const permData = this.permissionPrompts.get(id);
      if (permData) {
        this.permissionStripVisible = true;
        this.browserWindowInstance?.webContents.send(
          MainToRendererEventsForBrowserIPC.SHOW_PERMISSION_STRIP,
          permData
        );
      }

      const parentBounds = this.browserWindowInstance.contentView.getBounds();
      const yOffset = this.getYOffset();
      tab.getWebContentsViewInstance()?.setBounds({
        x: 0,
        y: yOffset,
        width: parentBounds.width,
        height: parentBounds.height - yOffset,
      });
      this.browserWindowInstance.contentView.addChildView(tab.getWebContentsViewInstance());
      // Only focus tab if find bar is not visible. When the find bar was
      // restored for this tab, focus the chrome WebContents instead so its
      // findInput.focus() can actually land in the search field.
      if (!focusPage) {
        // Left alone.
      } else if (!this.isFindInPageVisible()) {
        tab.getWebContentsViewInstance()?.webContents.focus();
      } else {
        this.browserWindowInstance.webContents.focus();
      }
    }
    this.browserWindowInstance?.webContents.send(MainToRendererEventsForBrowserIPC.TAB_ACTIVATED, {
      id: this.getActiveTab().id,
      title: this.getActiveTab().getTitle(),
      url: this.getActiveTab().getUrl(),
    });
  }

  // Activate the nth tab (1-based) in the visible strip order. Out-of-range
  // indices are ignored so an Alt+<n> for a tab that doesn't exist is a no-op.
  activateTabByIndex(oneBasedIndex: number): void {
    const tabs = this.getTabs();
    if (oneBasedIndex < 1 || oneBasedIndex > tabs.length) return;
    const target = tabs[oneBasedIndex - 1];
    if (!target || target.getId() === this.activeTabId) return;
    this.activateTab(target.getId(), true);
  }

  // Exposed so a tab's own before-input-event handler can feed Alt+<digit>
  // presses into the shared, per-window accumulator when the page holds focus.
  getTabSwitchManager(): TabSwitchManager {
    return this.tabSwitchManager;
  }

  getActiveTab(): Tab | null {
    if (this.activeTabId) {
      return this.tabs.get(this.activeTabId) || null;
    }
    return null;
  }

  getTabs(): Tab[] {
    return Array.from(this.tabs.values());
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  setActiveTabId(id: string): void {
    if (this.tabs.has(id)) {
      this.activeTabId = id;
    }
  }

  getTabById(id: string): Tab | null {
    return this.tabs.get(id) || null;
  }

  setTabPinned(id: string, pinned: boolean): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.setPinned(pinned);
    this.reorderPinnedTabs();
    this.browserWindowInstance?.webContents.send(
      pinned
        ? MainToRendererEventsForBrowserIPC.TAB_PINNED
        : MainToRendererEventsForBrowserIPC.TAB_UNPINNED,
      { id }
    );
  }

  // Reorders the tabs to match the requested id order (e.g. from a drag in the
  // Command-O tab switcher). Unknown ids are ignored and any tabs missing from
  // the requested order are appended in their existing order. The pinned-first
  // invariant is always enforced afterwards, so pinned tabs stick to the left
  // no matter where the user dropped them. The final order is broadcast to the
  // tab-strip renderer so the visible strip stays in sync.
  reorderTabs(orderedIds: string[]): void {
    const newTabs = new Map<string, Tab>();
    for (const id of orderedIds) {
      const tab = this.tabs.get(id);
      if (tab && !newTabs.has(id)) {
        newTabs.set(id, tab);
      }
    }
    for (const [id, tab] of this.tabs) {
      if (!newTabs.has(id)) {
        newTabs.set(id, tab);
      }
    }
    this.tabs = newTabs;
    this.reorderPinnedTabs();
    this.browserWindowInstance?.webContents.send(MainToRendererEventsForBrowserIPC.TABS_REORDERED, {
      order: this.getTabs().map((tab) => tab.getId()),
    });
  }

  // Keep the tab Map ordered with pinned tabs first, preserving each group's
  // relative order — mirroring how the renderer's tab strip reorders on pin.
  // This keeps getTabs() (and therefore the saved session order) matching what
  // the user actually sees.
  private reorderPinnedTabs(): void {
    const entries = Array.from(this.tabs.entries());
    const pinned = entries.filter(([, tab]) => tab.getIsPinned());
    const unpinned = entries.filter(([, tab]) => !tab.getIsPinned());
    this.tabs = new Map([...pinned, ...unpinned]);
  }

  // Lets a tab go to another window with its page running (AppWindowManager
  // .moveTabToWindow()): nothing of the page is closed. The strip drops it as
  // it would a closed tab, activating a neighbour, and the window closes if it
  // was the last. Null for a tab that isn't here, or once the window has
  // closed (its tabs' pages have gone with it).
  detachTab(id: string): Tab | null {
    const tab = this.tabs.get(id);
    if (!tab || !this.browserWindowInstance) return null;
    // A page already on its way out (the window is closing) stays to go.
    if (!tab.getIsSuspended() && !tab.getLiveWebContents()) return null;
    // Its permission prompt goes with it (PermissionManager shows it again in
    // the new window), and its find bar ends here.
    this.hidePermissionPrompt(id);
    this.findInPageState.delete(id);
    // The tab that takes over as the active one, as the strip picks it when
    // a tab closes: the one before, or the next for the first.
    let next: string | null = null;
    if (id === this.activeTabId) {
      const ids = Array.from(this.tabs.keys());
      const at = ids.indexOf(id);
      next = ids[at > 0 ? at - 1 : at + 1] ?? null;
      if (this.isFindInPageVisible()) this.findInPageManager.hide();
      tab.pauseActiveTime();
      const view = tab.getWebContentsViewInstance();
      if (view && this.browserWindowInstance.contentView.children.includes(view)) {
        this.browserWindowInstance.contentView.removeChildView(view);
      }
      this.activeTabId = null;
    }
    this.tabs.delete(id);
    // Activated here, without focus: the strip would ask for it, and that
    // focuses the page, pulling this window in front of the one the tab went
    // to (on macOS, back to this window's Space). The page gets the focus
    // when the user comes back to the window.
    this.browserWindowInstance.webContents.send(MainToRendererEventsForBrowserIPC.TAB_CLOSED, {
      id,
      nextActivatedByMain: !!next,
    });
    if (next) {
      void this.activateTab(next, false, false);
      this.focusPageOnReturn();
    }
    return tab;
  }

  // The next time the user comes back to this window, its active page takes
  // the focus, as it would have had it. Not if the user came back by clicking
  // into the address or find field, or an overlay is open. See detachTab().
  private focusPageOnReturn(): void {
    const browserWindow = this.browserWindowInstance;
    if (!browserWindow || this.focusPageOnReturnPending) return;
    this.focusPageOnReturnPending = true;
    browserWindow.once('focus', () => {
      this.focusPageOnReturnPending = false;
      // Once a click that brought the window back has placed its focus.
      setTimeout(async () => {
        const win = this.browserWindowInstance;
        const page = this.getActiveTab()?.getLiveWebContents();
        if (!win || !win.isFocused() || !page || page.isFocused()) return;
        if (this.unifiedOverlayManager?.hasAnyVisible()) return;
        if (win.webContents.isFocused()) {
          let typing = true;
          try {
            typing = await win.webContents.executeJavaScript(
              `(() => { const el = document.activeElement; return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable); })()`
            );
          } catch {
            // The chrome is going: leave it.
          }
          if (typing) return;
        }
        if (this.browserWindowInstance?.isFocused() && !page.isDestroyed()) page.focus();
      }, AppWindow.FOCUS_ON_RETURN_DELAY_MS);
    });
  }

  // Takes in a tab another window let go of (detachTab()), page and all, and
  // shows it: at index in the strip (kept within its pinned or unpinned
  // group), or at the end of its group.
  async adoptTab(tab: Tab, index?: number): Promise<void> {
    if (!this.browserWindowInstance) return;
    tab.setParentAppWindow(this);
    const entries = Array.from(this.tabs.entries());
    const pinnedCount = entries.filter(([, t]) => t.getIsPinned()).length;
    const [min, max] = tab.getIsPinned() ? [0, pinnedCount] : [pinnedCount, entries.length];
    const at = Math.min(Math.max(index ?? max, min), max);
    entries.splice(at, 0, [tab.getId(), tab]);
    this.tabs = new Map(entries);

    const chrome = this.browserWindowInstance.webContents;
    chrome.send(MainToRendererEventsForBrowserIPC.NEW_TAB_CREATED, {
      id: tab.getId(),
      title: tab.getTitle(),
      url: tab.getUrl(),
      index: at,
      faviconUrl: tab.getFaviconUrl(),
    });
    if (tab.getIsPinned()) {
      chrome.send(MainToRendererEventsForBrowserIPC.TAB_PINNED, { id: tab.getId() });
    }
    tab.syncWithChrome();
    // Its pending permission prompt, before activation shows the strip.
    PermissionManager.tabMovedToWindow(tab.getId(), this.id);
    // A built-in page loading afresh for this window shows once it has.
    await tab.whenReady();
    await this.activateTab(tab.getId());
  }

  getBrowserWindowInstance(): BrowserWindow | null {
    return this.browserWindowInstance;
  }

  toggleFullScreen(): void {
    if (this.browserWindowInstance) {
      this._desiredFullScreen = !this._desiredFullScreen;
      this.browserWindowInstance.setFullScreen(this._desiredFullScreen);
    }
  }

  updateViewBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    if (this.getActiveTab()) {
      this.getActiveTab().getWebContentsViewInstance()?.setBounds(bounds);
    }
  }

  // --- Page zoom (delegates to the active tab) ---

  zoomInActiveTab(): number {
    return this.getActiveTab()?.zoomIn() ?? 1;
  }

  zoomOutActiveTab(): number {
    return this.getActiveTab()?.zoomOut() ?? 1;
  }

  resetZoomActiveTab(): number {
    return this.getActiveTab()?.resetZoom() ?? 1;
  }

  getActiveTabZoomFactor(): number {
    return this.getActiveTab()?.getZoomFactor() ?? 1;
  }

  // --- Overlay methods (delegate to UnifiedOverlayManager) ---

  async showOptionsMenuOverlay(): Promise<void> {
    this.hideBlockedPopupsOverlay();
    this.hideCommandKOverlay();
    this.hideUrlAutocompleteOverlay();
    await this.overlayInitPromise;
    if (this.unifiedOverlayManager.isVisible('options-menu')) return;
    await this.unifiedOverlayManager.whenReady();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('options-menu');
  }

  // Closing with Esc (returnFocusToButton) hands focus back to the ⋮ button,
  // as a native menu does.
  hideOptionsMenuOverlay(returnFocusToButton = false): void {
    if (this.unifiedOverlayManager?.isVisible('options-menu')) {
      this.unifiedOverlayManager.hideOverlay('options-menu');
      this.removeOverlayViewIfEmpty();
      if (returnFocusToButton && this.browserWindowInstance) {
        this.browserWindowInstance.webContents.focus();
        this.browserWindowInstance.webContents.send(
          MainToRendererEventsForBrowserIPC.OVERLAY_VISIBILITY_CHANGED,
          { type: 'options-menu', visible: false, returnFocus: true }
        );
      }
    }
  }

  async showCommandKOverlay(): Promise<void> {
    this.hideBlockedPopupsOverlay();
    this.hideOptionsMenuOverlay();
    this.hideCommandOOverlay();
    this.hideUrlAutocompleteOverlay();
    await this.overlayInitPromise;
    if (this.unifiedOverlayManager.isVisible('command-k')) {
      this.hideCommandKOverlay();
      return;
    }
    await this.unifiedOverlayManager.whenReady();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('command-k');
  }

  hideCommandKOverlay(): void {
    if (this.unifiedOverlayManager?.isVisible('command-k')) {
      this.unifiedOverlayManager.hideOverlay('command-k');
      this.removeOverlayViewIfEmpty();
    }
  }

  async showCommandOOverlay(): Promise<void> {
    this.hideBlockedPopupsOverlay();
    this.hideOptionsMenuOverlay();
    this.hideCommandKOverlay();
    this.hideUrlAutocompleteOverlay();
    await this.overlayInitPromise;
    if (this.unifiedOverlayManager.isVisible('command-o')) {
      this.hideCommandOOverlay();
      return;
    }
    await this.unifiedOverlayManager.whenReady();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('command-o');
  }

  hideCommandOOverlay(): void {
    if (this.unifiedOverlayManager?.isVisible('command-o')) {
      this.unifiedOverlayManager.hideOverlay('command-o');
      this.removeOverlayViewIfEmpty();
    }
  }

  async showUrlAutocompleteOverlay(data: {
    bounds: { x: number; y: number; width: number; height: number };
    results: unknown[];
    activeIndex: number;
  }): Promise<void> {
    await this.overlayInitPromise;
    await this.unifiedOverlayManager.whenReady();
    this.urlAutocompleteBounds = data.bounds;
    const alreadyVisible = this.unifiedOverlayManager.isVisible('url-autocomplete');
    if (!alreadyVisible) {
      // Mark visible first so computeOverlayBounds returns the small region.
      this.unifiedOverlayManager.showOverlay('url-autocomplete', data);
    } else {
      this.unifiedOverlayManager.updateUrlAutocomplete({
        results: data.results as never,
        activeIndex: data.activeIndex,
      });
    }
    this.ensureOverlayViewAdded();
  }

  updateUrlAutocompleteOverlay(data: { results: unknown[]; activeIndex: number }): void {
    if (!this.unifiedOverlayManager?.isVisible('url-autocomplete')) return;
    this.unifiedOverlayManager.updateUrlAutocomplete({
      results: data.results as never,
      activeIndex: data.activeIndex,
    });
  }

  hideUrlAutocompleteOverlay(): void {
    if (this.unifiedOverlayManager?.isVisible('url-autocomplete')) {
      this.unifiedOverlayManager.hideOverlay('url-autocomplete');
      this.urlAutocompleteBounds = null;
      this.removeOverlayViewIfEmpty();
    }
  }

  // A press in the transparent margin the overlay view keeps around the
  // dropdown for its shadow (x, y in the view). It is a press on whatever lies
  // under the margin — the page, or the chrome's strips: the dropdown closes,
  // and the press is passed on there with its button and modifier keys. Only
  // the overlay itself may ask: a replayed press is a trusted click.
  // Focus moves to that target, or to the page for a press that isn't passed
  // on (Back / Forward), even when the chrome has already hidden the dropdown
  // (the press can focus the overlay view first); otherwise it would stay in
  // the removed view. The chrome's blur handler
  // (browser-layout/url-autocomplete.ts) then resets its own dropdown state.
  // Limits (DESIGN.md §4.4): a press can't reach a cross-site iframe, the
  // mouse's Back and Forward buttons only close the dropdown, and wheel, hover
  // and drags over the margin don't reach the page.
  dismissUrlAutocompleteOverlay(
    sender: WebContents,
    press?: {
      x: number;
      y: number;
      button: number;
      shiftKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      metaKey: boolean;
    }
  ): void {
    const overlayView = this.unifiedOverlayManager?.getWebContentsViewInstance();
    if (!overlayView || sender !== overlayView.webContents) return;
    // Read before hiding: the view's bounds turn the press into window space.
    const viewBounds = overlayView.getBounds();
    this.hideUrlAutocompleteOverlay();
    if (this.unifiedOverlayManager?.hasAnyVisible() || !this.browserWindowInstance) return;

    const isPress = !!press && !!viewBounds && Number.isFinite(press.x) && Number.isFinite(press.y);
    const x = isPress ? viewBounds.x + press.x : 0;
    const y = isPress ? viewBounds.y + press.y : 0;
    const tabView = this.getActiveTab()?.getWebContentsViewInstance();
    const tabBounds = tabView?.getBounds();
    const onPage =
      !isPress ||
      (!!tabBounds &&
        x >= tabBounds.x &&
        y >= tabBounds.y &&
        x < tabBounds.x + tabBounds.width &&
        y < tabBounds.y + tabBounds.height);
    const target = onPage ? tabView?.webContents : this.browserWindowInstance.webContents;
    if (!target) return;
    // Only the main three buttons replay: Back / Forward (3 / 4) would turn
    // into a left click. Those only close the dropdown, leaving focus with the
    // page: focusing the chrome would re-focus the address field and open the
    // dropdown again.
    if (!isPress || press.button < 0 || press.button > 2) {
      (tabView?.webContents ?? target).focus();
      return;
    }

    const origin = onPage && tabBounds ? tabBounds : { x: 0, y: 0 };
    const point = { x: Math.round(x - origin.x), y: Math.round(y - origin.y) };
    const button = press.button === 2 ? 'right' : press.button === 1 ? 'middle' : 'left';
    const modifiers: Array<'shift' | 'control' | 'alt' | 'meta'> = [];
    if (press.shiftKey) modifiers.push('shift');
    if (press.ctrlKey) modifiers.push('control');
    if (press.altKey) modifiers.push('alt');
    if (press.metaKey) modifiers.push('meta');
    const replay = () => {
      target.sendInputEvent({ type: 'mouseDown', ...point, button, clickCount: 1, modifiers });
      target.sendInputEvent({ type: 'mouseUp', ...point, button, clickCount: 1, modifiers });
    };
    // Focus the page before the press, as a real click would. The chrome is
    // the other way round: focusing it first re-focuses the address field,
    // which would open the dropdown again.
    if (onPage) {
      target.focus();
      replay();
    } else {
      replay();
      target.focus();
    }
  }

  forwardUrlAutocompleteResultClicked(data: unknown): void {
    if (!this.browserWindowInstance) return;
    this.browserWindowInstance.webContents.send(
      MainToRendererEventsForBrowserIPC.URL_AUTOCOMPLETE_RESULT_FORWARDED,
      data
    );
  }

  focusUrlBar(): void {
    this.hideOptionsMenuOverlay();
    this.hideCommandKOverlay();
    this.hideCommandOOverlay();
    if (!this.browserWindowInstance) return;
    this.browserWindowInstance.webContents.focus();
    this.browserWindowInstance.webContents.send(MainToRendererEventsForBrowserIPC.FOCUS_URL_BAR);
  }

  // Where typing goes when a window opens: the New Tab page (which keeps an
  // empty address) focuses its own search field; any other page gets the
  // address field, unless it moved in from another window, where the user was
  // using the page: the page keeps the focus.
  private focusForTyping(pageMovedIn = false): void {
    const tab = this.getActiveTab();
    if (!this.browserWindowInstance || !tab) return;
    if (tab.getUrl() === '' || pageMovedIn) {
      tab.getWebContentsViewInstance()?.webContents.focus();
    } else {
      this.focusUrlBar();
    }
  }

  sendToBuiltInPages(channel: string, data: unknown): void {
    this.tabs.forEach((tab) => {
      try {
        tab.sendToBuiltInPage(channel, data);
      } catch (_) {
        /* tab may be closing */
      }
    });
  }

  broadcastToTabs(channel: string, data: any): void {
    this.tabs.forEach((tab) => {
      try {
        tab.getWebContentsViewInstance()?.webContents?.send(channel, data);
      } catch (_) {
        /* tab may be closing */
      }
    });
  }

  // Permission prompt — rendered as a strip in browser_layout (per-tab)
  private permissionStripVisible = false;

  async showPermissionPrompt(data: PermissionPromptData): Promise<void> {
    if (!this.browserWindowInstance) return;
    const tabId = data.tabId || this.activeTabId;
    if (!tabId) return;
    this.permissionPrompts.set(tabId, data);

    // Only show the strip visually if this is the active tab
    if (tabId === this.activeTabId) {
      this.permissionStripVisible = true;
      this.browserWindowInstance.webContents.send(
        MainToRendererEventsForBrowserIPC.SHOW_PERMISSION_STRIP,
        data
      );
      this.resizeActiveTab();
    }
  }

  hidePermissionPrompt(tabId: string): void {
    this.permissionPrompts.delete(tabId);
    // Only the active tab's prompt is on screen: a background tab's going
    // (say that tab closed) mustn't take the active tab's strip down with it
    if (tabId !== this.activeTabId || !this.permissionStripVisible) return;
    this.permissionStripVisible = false;
    this.browserWindowInstance?.webContents.send(
      MainToRendererEventsForBrowserIPC.HIDE_PERMISSION_STRIP
    );
    this.resizeActiveTab();
  }

  async showIssueReportOverlay(): Promise<void> {
    if (!this.browserWindowInstance) return;
    this.hideBlockedPopupsOverlay();
    this.hideOptionsMenuOverlay();
    this.hideCommandKOverlay();
    this.hideUrlAutocompleteOverlay();
    await this.overlayInitPromise;
    if (this.unifiedOverlayManager.isVisible('issue-report')) return;
    await this.unifiedOverlayManager.whenReady();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('issue-report');
  }

  hideIssueReportOverlay(): void {
    if (this.unifiedOverlayManager?.isVisible('issue-report')) {
      this.unifiedOverlayManager.hideOverlay('issue-report');
      this.removeOverlayViewIfEmpty();
    }
  }

  // --- Alert / Confirm / Prompt overlay ---

  async showAlertOverlay(data: Omit<DialogRequest, 'requestId'>): Promise<DialogResponse> {
    if (!this.browserWindowInstance) {
      return { confirmed: false };
    }
    const requestId = uuid();
    const request: DialogRequest = { requestId, ...data };

    const responsePromise = new Promise<DialogResponse>((resolve) => {
      this.pendingDialogs.set(requestId, resolve);
    });

    this.hideUrlAutocompleteOverlay();
    this.hideBlockedPopupsOverlay();
    await this.overlayInitPromise;
    if (!this.unifiedOverlayManager) {
      this.pendingDialogs.delete(requestId);
      return { confirmed: false };
    }
    await this.unifiedOverlayManager.whenReady();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('alert', request);

    return responsePromise;
  }

  resolveDialog(requestId: string, response: DialogResponse): void {
    const resolver = this.pendingDialogs.get(requestId);
    if (!resolver) return;
    this.pendingDialogs.delete(requestId);
    resolver(response);
    this.hideAlertOverlay();
  }

  hideAlertOverlay(): void {
    if (this.unifiedOverlayManager?.isVisible('alert')) {
      this.unifiedOverlayManager.hideOverlay('alert');
      this.removeOverlayViewIfEmpty();
    }
  }

  // --- Basic auth overlay ---

  async showBasicAuthOverlay(
    data: Omit<BasicAuthRequest, 'requestId'>,
    callback: (creds: BasicAuthCreds | null) => void
  ): Promise<void> {
    if (!this.browserWindowInstance) {
      callback(null);
      return;
    }
    const requestId = uuid();
    const request: BasicAuthRequest = { requestId, ...data };
    this.pendingBasicAuth.set(requestId, callback);

    this.hideUrlAutocompleteOverlay();
    this.hideBlockedPopupsOverlay();
    await this.overlayInitPromise;
    if (!this.unifiedOverlayManager) {
      this.pendingBasicAuth.delete(requestId);
      callback(null);
      return;
    }
    await this.unifiedOverlayManager.whenReady();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('basic-auth', request);
  }

  resolveBasicAuth(requestId: string, creds: BasicAuthCreds | null): void {
    const callback = this.pendingBasicAuth.get(requestId);
    if (!callback) return;
    this.pendingBasicAuth.delete(requestId);
    callback(creds);
    this.hideBasicAuthOverlay();
  }

  hideBasicAuthOverlay(): void {
    if (this.unifiedOverlayManager?.isVisible('basic-auth')) {
      this.unifiedOverlayManager.hideOverlay('basic-auth');
      this.removeOverlayViewIfEmpty();
    }
  }

  findTabByWebContentsId(webContentsId: number): Tab | null {
    for (const tab of this.tabs.values()) {
      // A view has no webContents once its page is gone: a window being torn
      // down (destroyAllTabs()) keeps its tabs until it has closed.
      const view = tab.getWebContentsViewInstance();
      if (view?.webContents?.id === webContentsId) {
        return tab;
      }
    }
    return null;
  }

  // --- Find in page ---

  private isFindInPageVisible(): boolean {
    return this.findInPageManager?.isVisible ?? false;
  }

  async showFindInPage(): Promise<void> {
    this.hideOptionsMenuOverlay();
    this.hideCommandKOverlay();
    this.hideCommandOOverlay();

    if (this.isFindInPageVisible()) {
      this.hideFindInPage();
      return;
    }

    const activeTab = this.getActiveTab();
    if (activeTab && activeTab.getWebContentsViewInstance()) {
      this.findInPageManager.setActiveTabWebContents(
        activeTab.getWebContentsViewInstance().webContents
      );
    }

    if (this.activeTabId) this.findInPageState.set(this.activeTabId, { searchText: '' });
    this.findInPageManager.show();
    this.resizeActiveTab();
    // Move OS-level keyboard focus to the chrome WebContents so the renderer's
    // findInput.focus() actually lands in the search field. Done after
    // resizeActiveTab() because resizing the tab view can steal focus back to
    // the page. Mirrors the pattern in focusUrlBar().
    this.browserWindowInstance?.webContents.focus();
  }

  hideFindInPage(): void {
    if (this.isFindInPageVisible()) {
      if (this.activeTabId) this.findInPageState.delete(this.activeTabId);
      this.findInPageManager.hide();
      this.resizeActiveTab();
    }
  }

  findInPage(text: string, options?: { matchCase?: boolean }): void {
    if (!this.isFindInPageVisible()) return;
    this.findInPageManager.find(text, options);
  }

  findInPageNext(text: string, options?: { matchCase?: boolean }): void {
    if (!this.isFindInPageVisible()) return;
    this.findInPageManager.findNext(text, options);
  }

  findInPagePrevious(text: string, options?: { matchCase?: boolean }): void {
    if (!this.isFindInPageVisible()) return;
    this.findInPageManager.findPrevious(text, options);
  }

  stopFindInPage(): void {
    this.findInPageManager?.clearHighlights();
  }

  // --- SSL info ---

  private sslInfoDismissedAt = 0;

  async showSSLInfoOverlay(data: {
    sslStatus: string;
    sslDetails: any;
    url: string;
  }): Promise<void> {
    if (!this.browserWindowInstance) return;
    this.hideBlockedPopupsOverlay();
    this.hideOptionsMenuOverlay();
    this.hideCommandKOverlay();
    this.hideCommandOOverlay();
    // URL autocomplete restricts the shared overlay view to the URL bar
    // strip; leaving it open while SSL opens would clip the SSL panel.
    this.hideUrlAutocompleteOverlay();

    await this.overlayInitPromise;

    if (this.unifiedOverlayManager.isVisible('ssl-info')) {
      this.hideSSLInfoOverlay();
      return;
    }

    if (Date.now() - this.sslInfoDismissedAt < 300) {
      return;
    }

    this.unifiedOverlayManager.setSSLInfoOnDismiss(() => this.hideSSLInfoOverlay());

    // The field shows a certificate error on the warning too, before anything
    // is bypassed, so the popover only says "you bypassed" when it's true.
    let isBypassed = false;
    try {
      isBypassed = SSLManager.isHostBypassed(new URL(data.url).hostname);
    } catch {
      /* not a URL */
    }

    await this.unifiedOverlayManager.whenReady();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('ssl-info', { ...data, isBypassed });
  }

  hideSSLInfoOverlay(): void {
    if (this.unifiedOverlayManager?.isVisible('ssl-info')) {
      this.sslInfoDismissedAt = Date.now();
      this.unifiedOverlayManager.hideOverlay('ssl-info');
      this.removeOverlayViewIfEmpty();
    }
  }

  // --- Blocked pop-ups ---

  private blockedPopupsDismissedAt = 0;
  // The tab the open panel lists the pop-ups of.
  private blockedPopupsTabId: string | null = null;

  private blockedPopupsPanelData(tab: Tab): BlockedPopupsPanelData {
    const popups = tab.getBlockedPopups();
    return {
      tabId: tab.getId(),
      popups: PopupBlockerManager.toRows(popups),
      // A private window never offers "Always allow": the allowed list is
      // saved to disk.
      sites: PopupBlockerManager.toSites(popups, !this.isPrivate),
    };
  }

  isOverlayWebContents(webContents: WebContents): boolean {
    const overlay = this.unifiedOverlayManager?.getWebContentsViewInstance().webContents;
    return !!overlay && overlay === webContents;
  }

  async showBlockedPopupsOverlay(): Promise<void> {
    if (!this.browserWindowInstance) return;
    this.hideOptionsMenuOverlay();
    this.hideCommandKOverlay();
    this.hideCommandOOverlay();
    this.hideSSLInfoOverlay();
    // URL autocomplete would clip the overlay view to the address field.
    this.hideUrlAutocompleteOverlay();

    await this.overlayInitPromise;
    if (!this.unifiedOverlayManager) return;

    if (this.unifiedOverlayManager.isVisible('blocked-popups')) {
      this.hideBlockedPopupsOverlay();
      return;
    }
    // The press on the indicator that closed it (by taking focus) isn't
    // also a press that opens it again.
    if (Date.now() - this.blockedPopupsDismissedAt < 300) return;

    const tab = this.getActiveTab();
    if (!tab || tab.getBlockedPopups().length === 0) return;

    this.unifiedOverlayManager.setBlockedPopupsOnDismiss((returnFocus) =>
      this.hideBlockedPopupsOverlay(returnFocus)
    );
    await this.unifiedOverlayManager.whenReady();
    // Another tab may have come forward meanwhile.
    if (this.getActiveTab() !== tab || tab.getBlockedPopups().length === 0) return;
    this.blockedPopupsTabId = tab.getId();
    this.ensureOverlayViewAdded();
    this.unifiedOverlayManager.showOverlay('blocked-popups', this.blockedPopupsPanelData(tab));
  }

  // Closing with Esc (returnFocusToButton) hands focus back to the indicator.
  hideBlockedPopupsOverlay(returnFocusToButton = false): void {
    if (!this.unifiedOverlayManager?.isVisible('blocked-popups')) return;
    this.blockedPopupsDismissedAt = Date.now();
    this.blockedPopupsTabId = null;
    this.unifiedOverlayManager.hideOverlay('blocked-popups');
    this.removeOverlayViewIfEmpty();
    if (returnFocusToButton && this.browserWindowInstance) {
      this.browserWindowInstance.webContents.focus();
      this.browserWindowInstance.webContents.send(
        MainToRendererEventsForBrowserIPC.OVERLAY_VISIBILITY_CHANGED,
        { type: 'blocked-popups', visible: false, returnFocus: true }
      );
    }
  }

  // A tab's list changed (Tab.sendBlockedPopups()): an open panel for it
  // follows, and closes once there's nothing left to list.
  blockedPopupsChanged(tabId: string): void {
    if (tabId !== this.blockedPopupsTabId) return;
    if (!this.unifiedOverlayManager?.isVisible('blocked-popups')) return;
    const tab = this.tabs.get(tabId);
    if (!tab || tab.getBlockedPopups().length === 0) {
      this.hideBlockedPopupsOverlay();
      return;
    }
    this.unifiedOverlayManager.updateBlockedPopups(this.blockedPopupsPanelData(tab));
  }

  // Opens a refused pop-up in a new tab next to its page, in front, as a
  // link the user followed (no opener). It leaves the list.
  async openBlockedPopup(tabId: string, popupId: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    const url = tab?.getBlockedPopups().find((p) => p.id === popupId)?.url;
    if (!tab || !url || !PopupBlockerManager.canOpen(url)) return;
    tab.takeBlockedPopup(popupId);
    // The new tab's view would stack over the panel.
    this.hideBlockedPopupsOverlay();
    await this.createTab(url, true, tabId);
  }

  // Adds a site to the pop-up rules' allowed list: the one the panel showed,
  // and only while the tab still lists a pop-up its page tried to open (a
  // navigation clears the list). Never from a private window, whose sites
  // must not reach the settings on disk. Whether the list changed.
  alwaysAllowPopups(tabId: string, site: string): boolean {
    if (this.isPrivate) return false;
    const tab = this.tabs.get(tabId);
    if (!tab || !site || !tab.getBlockedPopups().some((p) => p.site === site)) return false;
    const added = PopupBlockerManager.allowSite(site);
    this.blockedPopupsChanged(tabId);
    return added;
  }

  // --- Misc ---

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  getTabCount(): number {
    return this.tabs.size;
  }

  getTabSummaries(): { url: string; title: string }[] {
    return Array.from(this.tabs.values()).map((tab) => ({
      url: tab.getUrl(),
      title: tab.getTitle(),
    }));
  }
}

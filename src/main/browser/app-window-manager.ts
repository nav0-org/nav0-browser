import {
  ClosedTabRecord,
  ClosedWindowRecord,
  MainToRendererEventsForBrowserIPC,
  RendererToMainEventsForBrowserIPC,
  DataStoreConstants,
  PartitionNames,
} from '../../constants/app-constants';
import { AppMenuManager } from './app-menu-manager';
import { AppWindow, AppWindowOptions, PermissionPromptData } from './app-window';
import { app, dialog, ipcMain, Menu } from 'electron';
import { Tab } from './tab';
import { DatabaseManager } from '../database/database-manager';
import { DataStoreManager } from '../database/data-store-manager';
import { SessionManager } from './session-manager';
import { SearchEngine } from '../web/search-engine';
import { BrowserSettings, DEFAULT_BROWSER_SETTINGS } from '../../types/settings-types';
import { PermissionManager, PermissionRequest } from './permission-manager';
import { NotificationManager } from './notification-manager';
import { TabDragManager } from './tab-drag-manager';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export abstract class AppWindowManager {
  private static windows: Map<string, AppWindow>;
  private static activeWindowId: string | null;
  // Window ids, the most recently focused first: the stacking order as far as
  // Electron lets us know it (a tab dropped where windows overlap goes to the
  // one in front).
  private static focusOrder: string[] = [];
  private static readonly MAX_CLOSED_WINDOWS = 3;
  private static closedTabs: ClosedTabRecord[] = [];
  private static readonly MAX_CLOSED_TABS = 10;
  private static hibernationTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly HIBERNATION_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
  private static readonly HIBERNATION_THRESHOLD_MS = 72 * 60 * 60 * 1000; // 72 hours

  public static async init(options?: { skipDefaultStartup?: boolean }) {
    AppWindowManager.windows = new Map();
    AppWindowManager.activeWindowId = null;
    AppWindowManager.cleanupLeftoverPrivatePartition();
    DatabaseManager.init();
    PermissionManager.init(DatabaseManager.getDatabase(false));
    PermissionManager.setCallbacks(
      (appWindowId: string, request: PermissionRequest) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (window) {
          const promptData: PermissionPromptData = {
            requestId: request.id,
            tabId: request.tabId,
            origin: request.origin,
            permissions: request.permissions,
            isSecure: request.isSecure,
            isPrivate: request.isPrivate,
            faviconUrl: request.faviconUrl,
            isInsecureBlocked: request.isInsecureBlocked,
            isFloodBlocked: request.isFloodBlocked,
            canRemember: !PermissionManager.isGrantAskedEveryTime(request.permission),
          };
          window.showPermissionPrompt(promptData);
        }
      },
      (appWindowId: string, tabId: string) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (window) {
          window.hidePermissionPrompt(tabId);
        }
      },
      (webContentsId: number) => {
        for (const window of AppWindowManager.windows.values()) {
          const tab = window.findTabByWebContentsId(webContentsId);
          if (tab) {
            return { appWindowId: window.id, tabId: tab.id, isPrivate: window.isPrivate };
          }
        }
        return null;
      }
    );
    NotificationManager.init();
    NotificationManager.setCallbacks(
      (webContentsId: number) => {
        for (const window of AppWindowManager.windows.values()) {
          const tab = window.findTabByWebContentsId(webContentsId);
          if (tab) {
            return { appWindowId: window.id, tabId: tab.id, isPrivate: window.isPrivate };
          }
        }
        return null;
      },
      (appWindowId: string, tabId: string) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (window) {
          const bw = window.getBrowserWindowInstance();
          if (bw) {
            if (bw.isMinimized()) bw.restore();
            bw.focus();
          }
          window.activateTab(tabId);
        }
      }
    );
    const stored = DataStoreManager.get(DataStoreConstants.BROWSER_SETTINGS) as
      | Partial<BrowserSettings>
      | undefined;
    const startupSettings: BrowserSettings = { ...DEFAULT_BROWSER_SETTINGS, ...stored };
    const startupMode = startupSettings.startupMode;

    // Register IPC handlers before any BrowserWindow is created so renderer
    // processes (which invoke handlers like UPDATE_BROWSER_VIEW_BOUNDS on
    // DOMContentLoaded) cannot race ahead of handler registration while this
    // method awaits session restoration or window readiness below.
    AppWindowManager.initIPCHandlers();
    TabDragManager.init();

    if (options?.skipDefaultStartup) {
      // Caller (CLI launcher) will create the requested window itself.
    } else if (startupMode === 'continue') {
      const sessionRestored = await SessionManager.restoreSession();
      if (!sessionRestored) {
        AppWindowManager.createWindow();
      }
    } else if (startupMode === 'specific-pages' && startupSettings.startupPages.length > 0) {
      const win = AppWindowManager.createWindow(false);
      await win.whenReady();
      const defaultTabs = win.getTabs();
      if (defaultTabs.length > 0) {
        defaultTabs[0].navigate(startupSettings.startupPages[0]);
      }
      for (let i = 1; i < startupSettings.startupPages.length; i++) {
        await win.createTab(startupSettings.startupPages[i], false);
      }
      const allTabs = win.getTabs();
      if (allTabs.length > 0) {
        win.activateTab(allTabs[0].getId());
      }
    } else {
      AppWindowManager.createWindow();
    }
    AppMenuManager.init();
    AppWindowManager.startHibernationChecker();
    SessionManager.startPeriodicSave();
  }
  // Earlier builds used a `persist:private` partition, which caused Electron
  // to write the entire private browsing session (cookies, cache, local
  // storage, IndexedDB, code caches, etc.) to <userData>/Partitions/private/
  // and never delete it. The partition is now in-memory, but any user who
  // upgrades from an older build still has that directory on disk. Wipe it
  // on startup so old private-mode artifacts don't linger forever.
  private static cleanupLeftoverPrivatePartition(): void {
    const legacyDir = path.join(
      app.getPath('userData'),
      'Partitions',
      PartitionNames.LEGACY_PRIVATE_DIRNAME
    );
    if (fs.existsSync(legacyDir)) {
      try {
        fs.rmSync(legacyDir, { recursive: true, force: true });
      } catch (e) {
        console.error('Failed to remove legacy private partition directory:', e);
      }
    }
  }

  static createWindow(isPrivate = false, options: AppWindowOptions = {}): AppWindow {
    const window = new AppWindow(isPrivate, DatabaseManager.getDatabase(isPrivate), options);
    AppWindowManager.windows.set(window.id, window);
    AppWindowManager.noteFocused(window.id);
    AppWindowManager.activateWindow(window.id);

    // Record tabs when the native window close event fires (OS close button, Alt+F4, etc.)
    const browserWindow = window.getBrowserWindowInstance();
    if (browserWindow) {
      browserWindow.on('focus', () => {
        AppWindowManager.setActiveWindowId(window.id);
        AppWindowManager.noteFocused(window.id);
      });
      browserWindow.on('close', () => {
        AppWindowManager.recordWindowTabs(window);
        // While its tabs are still there: the last normal window saves the
        // session as it closes (see SessionManager.saveOnWindowClose()).
        SessionManager.saveOnWindowClose(window);
        // Tear down every tab's WebContentsView before the BrowserWindow is
        // destroyed. Inactive tabs' views are orphaned (not children of
        // contentView) and would otherwise keep running — playing audio,
        // holding WebSockets open, etc. — long after the window is gone.
        window.destroyAllTabs();
      });
      browserWindow.on('closed', () => {
        AppWindowManager.windows.delete(window.id);
        AppWindowManager.focusOrder = AppWindowManager.focusOrder.filter((id) => id !== window.id);
        if (AppWindowManager.activeWindowId === window.id) {
          AppWindowManager.activeWindowId = null;
        }
      });
    }

    return window;
  }

  private static noteFocused(id: string): void {
    AppWindowManager.focusOrder = [id, ...AppWindowManager.focusOrder.filter((w) => w !== id)];
  }

  // The open windows, the most recently focused first.
  static getWindowsByRecentFocus(): AppWindow[] {
    return AppWindowManager.focusOrder
      .map((id) => AppWindowManager.windows.get(id))
      .filter((w): w is AppWindow => !!w);
  }

  // Moves a tab to another window with its page running: history, scroll
  // position, form input and playing media carry over, nothing reloads. At
  // index in the target's strip, or at the end. Never between private and
  // normal windows (separate sessions), nor out of private windows at all.
  static async moveTabToWindow(
    source: AppWindow,
    tabId: string,
    target: AppWindow,
    index?: number
  ): Promise<boolean> {
    if (source === target || source.isPrivate || target.isPrivate) return false;
    if (!target.getBrowserWindowInstance()) return false;
    const tab = source.detachTab(tabId);
    if (!tab) return false;
    await target.adoptTab(tab, index);
    const bw = target.getBrowserWindowInstance();
    if (bw?.isMinimized()) bw.restore();
    AppWindowManager.activateWindow(target.id);
    return true;
  }

  // Moves a tab, page and all, into a new window: at bounds (a tab dragged
  // out of its window), or filling the screen like any window. The tab stays
  // where it is until the new window is ready for it. Not for the only tab of
  // a window (it's alone already) or a private window's.
  static moveTabToNewWindow(
    source: AppWindow,
    tabId: string,
    bounds?: Electron.Rectangle
  ): AppWindow | null {
    if (source.isPrivate || source.getTabCount() < 2 || !source.getTabById(tabId)) return null;
    return AppWindowManager.createWindow(false, {
      bounds,
      firstTab: () => source.detachTab(tabId),
    });
  }

  private static startHibernationChecker(): void {
    AppWindowManager.hibernationTimer = setInterval(() => {
      AppWindowManager.checkAndHibernateTabs();
    }, AppWindowManager.HIBERNATION_CHECK_INTERVAL_MS);
  }

  private static checkAndHibernateTabs(): void {
    const now = Date.now();
    for (const window of AppWindowManager.windows.values()) {
      const activeTabId = window.getActiveTabId();
      for (const tab of window.getTabs()) {
        if (tab.getId() === activeTabId) continue;
        if (tab.getIsSuspended()) continue;
        const url = tab.getUrl();
        if (!url || url === '' || url.startsWith('Nav0://')) continue;
        if (now - tab.getLastActivatedAt().getTime() > AppWindowManager.HIBERNATION_THRESHOLD_MS) {
          tab.suspend();
        }
      }
    }
  }

  private static recordWindowTabs(window: AppWindow): void {
    if (window.isPrivate) return;
    // Avoid double-recording if already recorded
    if ((window as any)._tabsRecorded) return;
    (window as any)._tabsRecorded = true;

    const tabCount = window.getTabCount();
    const tabs = window.getTabSummaries();
    if (tabCount > 0) {
      AppWindowManager.recordClosedWindow({ tabCount, tabs, closedAt: Date.now() });
    }
  }

  static closeWindow(id: string): void {
    let window: AppWindow | null = null;
    let clearSession = false;
    if (id) {
      window = AppWindowManager.getWindowById(id);
    } else {
      window = AppWindowManager.getActiveWindow();
    }
    if (window) {
      // Record tabs before closing (the 'close' event handler will also try,
      // but the _tabsRecorded flag prevents double-recording)
      AppWindowManager.recordWindowTabs(window);

      const remainingPrivateWindows: Array<AppWindow> = [];
      AppWindowManager.windows.forEach((element) => {
        if (element.isPrivate && element.id != id) {
          remainingPrivateWindows.push(element);
        }
      });
      if (window.isPrivate && remainingPrivateWindows.length === 0) {
        clearSession = true;
      }
      window.closeWindow(clearSession);
    }
    AppWindowManager.windows.delete(id);
    if (AppWindowManager.activeWindowId === id) {
      AppWindowManager.activeWindowId = null;
    }
  }

  private static recordClosedWindow(record: ClosedWindowRecord): void {
    let closedWindows = AppWindowManager.getClosedWindows();
    closedWindows.push(record);
    if (closedWindows.length > AppWindowManager.MAX_CLOSED_WINDOWS) {
      closedWindows = closedWindows.slice(-AppWindowManager.MAX_CLOSED_WINDOWS);
    }
    DataStoreManager.set(DataStoreConstants.CLOSED_WINDOWS, closedWindows);
  }

  static getClosedWindows(): ClosedWindowRecord[] {
    const data = DataStoreManager.get(DataStoreConstants.CLOSED_WINDOWS);
    if (Array.isArray(data)) return data;
    return [];
  }

  static removeClosedWindowByIndex(reverseIndex: number): ClosedWindowRecord | null {
    const closedWindows = AppWindowManager.getClosedWindows();
    // The list is displayed reversed (most-recent-first), so convert index
    const actualIndex = closedWindows.length - 1 - reverseIndex;
    if (actualIndex < 0 || actualIndex >= closedWindows.length) return null;
    const removed = closedWindows.splice(actualIndex, 1)[0];
    DataStoreManager.set(DataStoreConstants.CLOSED_WINDOWS, closedWindows);
    return removed || null;
  }

  static recordClosedTab(record: ClosedTabRecord): void {
    AppWindowManager.closedTabs.push(record);
    if (AppWindowManager.closedTabs.length > AppWindowManager.MAX_CLOSED_TABS) {
      AppWindowManager.closedTabs = AppWindowManager.closedTabs.slice(
        -AppWindowManager.MAX_CLOSED_TABS
      );
    }
  }

  static getRecentlyClosedTabs(): ClosedTabRecord[] {
    return [...AppWindowManager.closedTabs].reverse();
  }

  static popLastClosedTab(): ClosedTabRecord | null {
    return AppWindowManager.closedTabs.pop() || null;
  }

  static removeClosedTabByIndex(reverseIndex: number): ClosedTabRecord | null {
    // reverseIndex is the index in the reversed (most-recent-first) list
    const actualIndex = AppWindowManager.closedTabs.length - 1 - reverseIndex;
    if (actualIndex < 0 || actualIndex >= AppWindowManager.closedTabs.length) return null;
    return AppWindowManager.closedTabs.splice(actualIndex, 1)[0] || null;
  }

  static activateWindow(id: string): void {
    if (AppWindowManager.windows.has(id)) {
      AppWindowManager.activeWindowId = id;
    }
    AppWindowManager.getWindowById(id).getBrowserWindowInstance().focus();
  }
  static getActiveWindow(): AppWindow | null {
    if (AppWindowManager.activeWindowId) {
      return AppWindowManager.windows.get(AppWindowManager.activeWindowId) || null;
    }
    return null;
  }
  static getWindows(): AppWindow[] {
    return Array.from(AppWindowManager.windows.values());
  }

  // Main wrote browser-settings itself. An open Settings page holds its own
  // copy of them and saves the whole copy on its next change, so it takes
  // these keys again first (and shows them). Every window: a Settings page
  // in a private window saves the same settings.
  static notifyBrowserSettingsChanged(keys: (keyof BrowserSettings)[]): void {
    for (const window of AppWindowManager.getWindows()) {
      window.sendToBuiltInPages(MainToRendererEventsForBrowserIPC.BROWSER_SETTINGS_CHANGED, {
        keys,
      });
    }
  }
  static getActiveWindowId(): string | null {
    return AppWindowManager.activeWindowId;
  }
  static setActiveWindowId(id: string): void {
    if (AppWindowManager.windows.has(id)) {
      AppWindowManager.activeWindowId = id;
    }
  }

  static getWindowById(id: string): AppWindow | null {
    return AppWindowManager.windows.get(id) || null;
  }

  static findWindowByWebContentsId(webContentsId: number): AppWindow | null {
    for (const window of AppWindowManager.windows.values()) {
      if (window.findTabByWebContentsId(webContentsId)) {
        return window;
      }
    }
    return null;
  }

  static initIPCHandlers(): void {
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.CREATE_TAB,
      async (event, appWindowId: string, url: string, activateNewTab: boolean) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (window) {
          const newTab = await window.createTab(url, activateNewTab);
          return { id: newTab.id, title: newTab.getTitle(), url: newTab.getUrl() };
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.ACTIVATE_TAB,
      async (event, appWindowId: string, tabId: string, isUserInitiated: boolean) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (window) {
          window.activateTab(tabId, isUserInitiated);
          return {};
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.CLOSE_TAB,
      async (event, appWindowId: string, tabId: string, isUserInitiated: boolean) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (window) {
          const closedRecord = window.closeTab(tabId, isUserInitiated);
          if (closedRecord) {
            AppWindowManager.recordClosedTab(closedRecord);
          }
          return {};
        }
      }
    );

    ipcMain.handle(RendererToMainEventsForBrowserIPC.GET_ACTIVE_APP_WINDOW_ID, async (event) => {
      return { activeWindowId: AppWindowManager.activeWindowId };
    });

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.NAVIGATE,
      async (event, appWindowId: string | null, tabId: string | null, url: string) => {
        let appWindow: AppWindow;
        let tab: Tab;
        if (appWindowId) {
          appWindow = AppWindowManager.getWindowById(appWindowId);
        } else {
          appWindow = AppWindowManager.getActiveWindow();
        }
        if (appWindow && tabId) {
          tab = AppWindowManager.getWindowById(appWindowId).getTabById(tabId);
        } else if (appWindow) {
          tab = appWindow.getActiveTab();
        }
        if (tab) {
          return tab.navigate(url);
        }
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.GO_BACK,
      async (event, appWindowId: string, tabId: string) => {
        let appWindow: AppWindow;
        let tab: Tab;
        if (appWindowId) {
          appWindow = AppWindowManager.getWindowById(appWindowId);
        } else {
          appWindow = AppWindowManager.getActiveWindow();
        }
        if (appWindow && tabId) {
          tab = AppWindowManager.getWindowById(appWindowId).getTabById(tabId);
        } else if (appWindow) {
          tab = appWindow.getActiveTab();
        }

        tab?.goBack();
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.GO_FORWARD,
      async (event, appWindowId: string, tabId: string) => {
        let appWindow: AppWindow;
        let tab: Tab;
        if (appWindowId) {
          appWindow = AppWindowManager.getWindowById(appWindowId);
        } else {
          appWindow = AppWindowManager.getActiveWindow();
        }
        if (appWindow && tabId) {
          tab = AppWindowManager.getWindowById(appWindowId).getTabById(tabId);
        } else if (appWindow) {
          tab = appWindow.getActiveTab();
        }

        tab?.goForward();
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.REFRESH,
      async (event, appWindowId: string, tabId: string) => {
        let appWindow: AppWindow;
        let tab: Tab;
        if (appWindowId) {
          appWindow = AppWindowManager.getWindowById(appWindowId);
        } else {
          appWindow = AppWindowManager.getActiveWindow();
        }
        if (appWindow && tabId) {
          tab = AppWindowManager.getWindowById(appWindowId).getTabById(tabId);
        } else if (appWindow) {
          tab = appWindow.getActiveTab();
        }

        if (tab && tab.getWebContentsViewInstance()) {
          return tab.getWebContentsViewInstance().webContents.reload();
        }
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.HARD_RELOAD,
      async (event, appWindowId: string, tabId: string) => {
        let appWindow: AppWindow;
        let tab: Tab;
        if (appWindowId) {
          appWindow = AppWindowManager.getWindowById(appWindowId);
        } else {
          appWindow = AppWindowManager.getActiveWindow();
        }
        if (appWindow && tabId) {
          tab = AppWindowManager.getWindowById(appWindowId).getTabById(tabId);
        } else if (appWindow) {
          tab = appWindow.getActiveTab();
        }

        tab?.hardReload();
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.STOP_LOADING,
      async (event, appWindowId: string, tabId: string) => {
        let appWindow: AppWindow;
        let tab: Tab;
        if (appWindowId) {
          appWindow = AppWindowManager.getWindowById(appWindowId);
        } else {
          appWindow = AppWindowManager.getActiveWindow();
        }
        if (appWindow && tabId) {
          tab = AppWindowManager.getWindowById(appWindowId).getTabById(tabId);
        } else if (appWindow) {
          tab = appWindow.getActiveTab();
        }

        if (tab && tab.getWebContentsViewInstance()) {
          return tab.getWebContentsViewInstance().webContents.stop();
        }
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.UPDATE_BROWSER_VIEW_BOUNDS,
      async (
        event,
        appWindowId: string,
        bounds: { x: number; y: number; width: number; height: number }
      ) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (window) {
          return window.updateViewBounds(bounds);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.CLOSE_WINDOW,
      async (event, appWindowId: string) => {
        AppWindowManager.closeWindow(appWindowId);
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.TOGGLE_FULLSCREEN_WINDOW,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        window?.toggleFullScreen();
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_OPTIONS_MENU,
      async (event, appWindowId: string) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (window) {
          return window.showOptionsMenuOverlay();
        }
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.HANDLE_FILE_SELECTION,
      async (
        event,
        appWindowId: string,
        tabId: string,
        extensions: string[]
      ): Promise<string[] | null> => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (tabId) {
          return window.getTabById(tabId).handleFileSelection(extensions);
        } else {
          return window.getActiveTab().handleFileSelection(extensions);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_OPTIONS_MENU,
      async (event, appWindowId: string, returnFocus?: boolean) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (window) {
          return window.hideOptionsMenuOverlay(returnFocus === true);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_COMMAND_K_OVERLAY,
      async (event, appWindowId: string) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (window) {
          return window.showCommandKOverlay();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_COMMAND_K_OVERLAY,
      async (event, appWindowId: string) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (window) {
          return window.hideCommandKOverlay();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_URL_AUTOCOMPLETE_OVERLAY,
      async (event, appWindowId: string, data) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) return window.showUrlAutocompleteOverlay(data);
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.UPDATE_URL_AUTOCOMPLETE_OVERLAY,
      (event, appWindowId: string, data) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) window.updateUrlAutocompleteOverlay(data);
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_URL_AUTOCOMPLETE_OVERLAY,
      (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) window.hideUrlAutocompleteOverlay();
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.DISMISS_URL_AUTOCOMPLETE_OVERLAY,
      (
        event,
        appWindowId: string,
        press?: {
          x: number;
          y: number;
          button: number;
          shiftKey: boolean;
          ctrlKey: boolean;
          altKey: boolean;
          metaKey: boolean;
        }
      ) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) window.dismissUrlAutocompleteOverlay(event.sender, press);
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.URL_AUTOCOMPLETE_RESULT_CLICKED,
      (event, appWindowId: string, data) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) window.forwardUrlAutocompleteResultClicked(data);
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_COMMAND_O_OVERLAY,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.showCommandOOverlay();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_COMMAND_O_OVERLAY,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.hideCommandOOverlay();
        }
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.FETCH_ALL_WINDOWS_TABS,
      async (event, isPrivate: boolean) => {
        const result: Array<{
          windowId: string;
          windowName: string;
          isPrivate: boolean;
          tabs: Array<{
            id: string;
            title: string;
            url: string;
            faviconUrl: string | null;
            isActive: boolean;
            isPinned: boolean;
          }>;
        }> = [];
        let windowIndex = 0;
        for (const window of AppWindowManager.windows.values()) {
          if (window.isPrivate !== isPrivate) continue;
          const activeTabId = window.getActiveTabId();
          const tabs = window.getTabs().map((tab) => ({
            id: tab.getId(),
            title: tab.getTitle(),
            url: tab.getUrl(),
            faviconUrl: tab.getFaviconUrl(),
            isActive: tab.getId() === activeTabId,
            isPinned: tab.getIsPinned(),
          }));
          const label = window.isPrivate
            ? `Private Window ${windowIndex + 1}`
            : `Window ${windowIndex + 1}`;
          result.push({
            windowId: window.id,
            windowName: label,
            isPrivate: window.isPrivate,
            tabs,
          });
          windowIndex++;
        }
        return result;
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.MOVE_TAB_TO_WINDOW,
      async (event, sourceWindowId: string, tabId: string, targetWindowId: string) => {
        const sourceWindow = AppWindowManager.getWindowById(sourceWindowId);
        const targetWindow = AppWindowManager.getWindowById(targetWindowId);
        if (!sourceWindow || !targetWindow) return { success: false };
        if (sourceWindow.isPrivate || targetWindow.isPrivate) return { success: false };
        if (sourceWindowId === targetWindowId) return { success: false };

        const success = await AppWindowManager.moveTabToWindow(sourceWindow, tabId, targetWindow);
        return { success };
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.REORDER_TABS,
      async (event, windowId: string, orderedIds: string[]) => {
        const window = AppWindowManager.getWindowById(windowId);
        if (!window) return { success: false };
        window.reorderTabs(orderedIds);
        return { success: true };
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_FIND_IN_PAGE,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.showFindInPage();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_FIND_IN_PAGE,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.hideFindInPage();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.FIND_IN_PAGE,
      async (event, appWindowId: string, text: string, options?: { matchCase?: boolean }) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.findInPage(text, options);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.FIND_IN_PAGE_NEXT,
      async (event, appWindowId: string, text: string, options?: { matchCase?: boolean }) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.findInPageNext(text, options);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.FIND_IN_PAGE_PREVIOUS,
      async (event, appWindowId: string, text: string, options?: { matchCase?: boolean }) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.findInPagePrevious(text, options);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.STOP_FIND_IN_PAGE,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.stopFindInPage();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_ISSUE_REPORT,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.showIssueReportOverlay();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_ISSUE_REPORT,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.hideIssueReportOverlay();
        }
      }
    );

    // Alert / confirm / prompt — triggered by the web-content preload polyfill.
    // Uses sendSync so the page script blocks until the user responds, matching
    // real browser semantics for window.alert/confirm/prompt.
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.WEB_CONTENT_DIALOG_REQUEST,
      async (
        event,
        payload: { kind: 'alert' | 'confirm' | 'prompt'; message: string; defaultValue?: string }
      ) => {
        const webContentsId = event.sender.id;
        const window = AppWindowManager.findWindowByWebContentsId(webContentsId);
        if (!window) {
          event.returnValue = { confirmed: false };
          return;
        }
        let origin = 'about:blank';
        try {
          const url = event.sender.getURL();
          origin = url ? new URL(url).origin : origin;
        } catch {
          /* keep default */
        }

        // Surface the triggering tab before showing the overlay so the dialog
        // isn't rendered over an unrelated tab's content.
        const tab = window.findTabByWebContentsId(event.sender.id);
        if (tab && window.getActiveTabId() !== tab.id) {
          window.activateTab(tab.id, false);
        }
        window.getBrowserWindowInstance()?.focus();

        const response = await window.showAlertOverlay({
          kind: payload.kind,
          message: typeof payload.message === 'string' ? payload.message : '',
          defaultValue: payload.defaultValue,
          origin,
        });
        event.returnValue = response;
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.DIALOG_RESPONSE,
      (
        event,
        appWindowId: string,
        requestId: string,
        response: { confirmed: boolean; value?: string }
      ) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.resolveDialog(requestId, response);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_ALERT_OVERLAY,
      (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.hideAlertOverlay();
        }
      }
    );

    // Basic auth
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.BASIC_AUTH_RESPONSE,
      (
        event,
        appWindowId: string,
        requestId: string,
        creds: { username: string; password: string } | null
      ) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.resolveBasicAuth(requestId, creds);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_BASIC_AUTH_OVERLAY,
      (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          window.hideBasicAuthOverlay();
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_SSL_INFO,
      async (
        event,
        appWindowId: string,
        data: { sslStatus: string; sslDetails: any; url: string }
      ) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.showSSLInfoOverlay(data);
        }
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_SSL_INFO,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (window) {
          return window.hideSSLInfoOverlay();
        }
      }
    );

    // Blocked pop-ups: the address field's indicator opens the panel, whose
    // actions name the tab and the pop-up by id (main looks up the URL) or the
    // site, which main checks against the tab's list.
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_BLOCKED_POPUPS,
      async (event, appWindowId: string) => {
        await AppWindowManager.getWindowById(appWindowId)?.showBlockedPopupsOverlay();
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.HIDE_BLOCKED_POPUPS,
      (event, appWindowId: string) => {
        AppWindowManager.getWindowById(appWindowId)?.hideBlockedPopupsOverlay();
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.OPEN_BLOCKED_POPUP,
      async (event, appWindowId: string, tabId: string, popupId: string) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (!window?.isOverlayWebContents(event.sender)) return;
        await window.openBlockedPopup(tabId, popupId);
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.ALWAYS_ALLOW_POPUPS,
      (event, appWindowId: string, tabId: string, site: string) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (!window?.isOverlayWebContents(event.sender)) return;
        if (typeof tabId !== 'string' || typeof site !== 'string') return;
        if (window.alwaysAllowPopups(tabId, site)) {
          AppWindowManager.notifyBrowserSettingsChanged(['popupAllowedSites']);
        }
      }
    );

    ipcMain.on(RendererToMainEventsForBrowserIPC.SHOW_ABOUT_PANEL, async () => {
      app.showAboutPanel();
    });

    ipcMain.handle(RendererToMainEventsForBrowserIPC.GET_ABOUT_INFO, async () => {
      let executableChecksum = '';
      try {
        const execPath = app.getPath('exe');
        const fileBuffer = fs.readFileSync(execPath);
        executableChecksum = crypto.createHash('sha256').update(fileBuffer).digest('hex');
      } catch {
        executableChecksum = 'unavailable';
      }

      let asarChecksum = '';
      try {
        const asarPath = path.join(path.dirname(app.getAppPath()), 'app.asar');
        if (fs.existsSync(asarPath)) {
          const asarBuffer = fs.readFileSync(asarPath);
          asarChecksum = crypto.createHash('sha256').update(asarBuffer).digest('hex');
        } else {
          asarChecksum = 'not packaged (dev mode)';
        }
      } catch {
        asarChecksum = 'unavailable';
      }

      return {
        appVersion: app.getVersion(),
        isPackaged: app.isPackaged,
        electronVersion: process.versions.electron,
        chromiumVersion: process.versions.chrome,
        nodeVersion: process.versions.node,
        v8Version: process.versions.v8,
        platform: process.platform,
        arch: process.arch,
        osVersion: process.getSystemVersion(),
        appPath: app.getAppPath(),
        executableChecksum,
        asarChecksum,
      };
    });

    ipcMain.on(RendererToMainEventsForBrowserIPC.CREATE_NEW_APP_WINDOW, async (event) => {
      AppWindowManager.createWindow(false);
    });

    ipcMain.on(RendererToMainEventsForBrowserIPC.CREATE_NEW_PRIVATE_APP_WINDOW, async (event) => {
      AppWindowManager.createWindow(true);
    });

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.GET_SEARCH_URL,
      async (event, searchTerm: string) => {
        return await SearchEngine.getSearchUrl(searchTerm);
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.TOGGLE_READER_MODE,
      async (event, appWindowId: string, tabId: string) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (window) {
          const tab = tabId ? window.getTabById(tabId) : window.getActiveTab();
          if (tab) {
            await tab.toggleReaderMode();
          }
        }
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.DOWNLOAD_CURRENT_PDF,
      async (event, appWindowId: string, tabId: string) => {
        const window = AppWindowManager.getWindowById(appWindowId);
        if (window) {
          const tab = tabId ? window.getTabById(tabId) : window.getActiveTab();
          if (tab) {
            tab.downloadCurrentPdf();
          }
        }
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.FETCH_OPEN_TABS,
      async (event, appWindowId: string) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (window) {
          return window.getTabs().map((tab) => ({
            id: tab.getId(),
            title: tab.getTitle(),
            url: tab.getUrl(),
            faviconUrl: tab.getFaviconUrl(),
          }));
        }
        return [];
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.FETCH_RECENTLY_CLOSED_TABS,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (!window || window.isPrivate) return [];
        return AppWindowManager.getRecentlyClosedTabs();
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.RESTORE_CLOSED_TAB,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (!window || window.isPrivate) return null;
        const closedTab = AppWindowManager.popLastClosedTab();
        if (!closedTab) return null;
        const tab = await window.createTab(closedTab.url, true);
        return { id: tab.getId(), title: tab.getTitle(), url: tab.getUrl() };
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.RESTORE_CLOSED_TAB_BY_INDEX,
      async (event, appWindowId: string, index: number) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (!window || window.isPrivate) return null;
        const closedTab = AppWindowManager.removeClosedTabByIndex(index);
        if (!closedTab) return null;
        const tab = await window.createTab(closedTab.url, true);
        return { id: tab.getId(), title: tab.getTitle(), url: tab.getUrl() };
      }
    );

    ipcMain.handle(RendererToMainEventsForBrowserIPC.FETCH_CLOSED_WINDOWS, async () => {
      return AppWindowManager.getClosedWindows().reverse();
    });

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.RESTORE_CLOSED_WINDOW,
      async (event, index: number) => {
        const closedWindow = AppWindowManager.removeClosedWindowByIndex(index);
        if (!closedWindow || !closedWindow.tabs || closedWindow.tabs.length === 0) return null;
        const restoredUrls = closedWindow.tabs.filter(
          (t) => t.url && t.url !== '' && !t.url.startsWith('Nav0://')
        );
        if (restoredUrls.length === 0) return null;
        const newWindow = AppWindowManager.createWindow(false);
        // Wait for the window's renderer to load and its default New Tab to be created
        await newWindow.whenReady();
        // Navigate the default tab to the first restored URL instead of closing it
        const defaultTabs = newWindow.getTabs();
        if (defaultTabs.length > 0) {
          defaultTabs[0].navigate(restoredUrls[0].url);
        }
        // Create remaining tabs in suspended state — they load only when activated
        for (let i = 1; i < restoredUrls.length; i++) {
          newWindow.createSuspendedTab(
            restoredUrls[i].url,
            restoredUrls[i].title || 'Restored Tab'
          );
        }
        return { ok: true };
      }
    );

    ipcMain.handle(RendererToMainEventsForBrowserIPC.FETCH_SESSION_STATE, async () => {
      const session = SessionManager.getSavedSession();
      if (!session) return null;
      return {
        windowCount: session.windows.length,
        totalTabCount: session.windows.reduce((sum, w) => sum + w.tabs.length, 0),
        savedAt: session.savedAt,
      };
    });

    ipcMain.handle(RendererToMainEventsForBrowserIPC.RESTORE_PREVIOUS_SESSION, async () => {
      const restored = await SessionManager.restoreSession();
      return { ok: restored };
    });

    ipcMain.on(RendererToMainEventsForBrowserIPC.PRINT_PAGE, async (event, appWindowId: string) => {
      const window = appWindowId
        ? AppWindowManager.getWindowById(appWindowId)
        : AppWindowManager.getActiveWindow();
      if (!window) return;
      const activeTab = window.getActiveTab();
      if (!activeTab || !activeTab.getWebContentsViewInstance()) return;
      activeTab.getWebContentsViewInstance().webContents.print();
    });

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.TOGGLE_DEV_TOOLS,
      async (event, appWindowId: string) => {
        const settings = DataStoreManager.get(
          DataStoreConstants.BROWSER_SETTINGS
        ) as BrowserSettings;
        const merged = { ...DEFAULT_BROWSER_SETTINGS, ...settings };
        if (!merged.devToolsEnabled) return;
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (!window) return;
        const activeTab = window.getActiveTab();
        if (!activeTab || !activeTab.getWebContentsViewInstance()) return;
        activeTab.getWebContentsViewInstance().webContents.toggleDevTools();
      }
    );

    // --- Page zoom (Chrome-style, per active tab) ---
    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.ZOOM_IN,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        return window?.zoomInActiveTab() ?? 1;
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.ZOOM_OUT,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        return window?.zoomOutActiveTab() ?? 1;
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.ZOOM_RESET,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        return window?.resetZoomActiveTab() ?? 1;
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.GET_ZOOM_FACTOR,
      async (event, appWindowId: string) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        return window?.getActiveTabZoomFactor() ?? 1;
      }
    );

    ipcMain.on(
      RendererToMainEventsForBrowserIPC.SHOW_TAB_CONTEXT_MENU,
      async (event, appWindowId: string, tabId: string, isPinned: boolean) => {
        const window = appWindowId
          ? AppWindowManager.getWindowById(appWindowId)
          : AppWindowManager.getActiveWindow();
        if (!window) return;
        const tab = window.getTabById(tabId);
        if (!tab) return;

        // A suspended tab (restored and not opened yet, or hibernated) has no
        // page. It gets the menu all the same: its reloads load it, mute is
        // the tab's own (applied when it loads), and only Print, which needs
        // a page to act on, is disabled.
        const hasPage = !!tab.getLiveWebContents();
        const canReload = hasPage || tab.getIsSuspended();
        const isMuted = tab.getIsMuted();

        // Items read the tab's webContents when clicked: the page can close
        // the tab (window.close()) while the menu is open.
        const template: Electron.MenuItemConstructorOptions[] = [
          {
            label: isPinned ? 'Unpin Tab' : 'Pin Tab',
            click: () => {
              window.setTabPinned(tabId, !isPinned);
            },
          },
          { type: 'separator' },
          {
            label: 'Reload Tab',
            enabled: canReload,
            click: () => {
              tab.reload();
            },
          },
          {
            label: 'Hard Reload Tab',
            enabled: canReload,
            click: () => {
              tab.hardReload();
            },
          },
          {
            label: 'Duplicate Tab',
            click: () => {
              const url = tab.getUrl();
              window.createTab(url, true);
            },
          },
          {
            label: 'Print…',
            enabled: hasPage,
            click: () => {
              tab.getLiveWebContents()?.print();
            },
          },
          { type: 'separator' },
          {
            label: isMuted ? 'Unmute Tab' : 'Mute Tab',
            click: () => {
              tab.setMuted(!isMuted);
            },
          },
          { type: 'separator' },
          {
            label: 'Close Tab',
            click: () => {
              const closedRecord = window.closeTab(tabId, true);
              if (closedRecord) {
                AppWindowManager.recordClosedTab(closedRecord);
              }
            },
          },
          {
            label: 'Close Other Tabs',
            enabled: window.getTabs().length > 1,
            click: () => {
              const allTabs = window.getTabs();
              for (const t of allTabs) {
                if (t.getId() !== tabId) {
                  const closedRecord = window.closeTab(t.getId(), true);
                  if (closedRecord) {
                    AppWindowManager.recordClosedTab(closedRecord);
                  }
                }
              }
            },
          },
        ];

        // "Move to Another Window" submenu — only for non-private windows
        if (!window.isPrivate) {
          const otherWindows = AppWindowManager.getWindows().filter(
            (w) => w.id !== window.id && !w.isPrivate
          );

          // The page moves with the tab, running (see moveTabToWindow()).
          const moveSubmenu: Electron.MenuItemConstructorOptions[] = [
            {
              label: 'New Window',
              // The only tab of a window is in a window of its own already.
              enabled: window.getTabCount() > 1,
              click: () => {
                AppWindowManager.moveTabToNewWindow(window, tabId);
              },
            },
          ];

          if (otherWindows.length > 0) {
            moveSubmenu.push({ type: 'separator' });
            for (let index = 0; index < otherWindows.length; index++) {
              const targetWindow = otherWindows[index];
              const activeTab = targetWindow.getActiveTab();
              const label = activeTab
                ? activeTab.getTitle() || `Window ${index + 1}`
                : `Window ${index + 1}`;
              moveSubmenu.push({
                label,
                click: () => {
                  AppWindowManager.moveTabToWindow(window, tabId, targetWindow);
                },
              });
            }
          }

          template.splice(-2, 0, {
            label: 'Move to Another Window',
            submenu: moveSubmenu,
          });
        }

        const menu = Menu.buildFromTemplate(template);
        menu.popup({ window: window.getBrowserWindowInstance() });
      }
    );

    ipcMain.handle(
      RendererToMainEventsForBrowserIPC.OPEN_PDF_FILE,
      async (event, appWindowId: string) => {
        let window: AppWindow | null = null;
        if (appWindowId) {
          window = AppWindowManager.getWindowById(appWindowId);
        } else {
          window = AppWindowManager.getActiveWindow();
        }
        if (!window) return null;

        const result = await dialog.showOpenDialog(window.getBrowserWindowInstance(), {
          properties: ['openFile'],
          filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
        });

        if (result.canceled || result.filePaths.length === 0) return null;

        const filePath = result.filePaths[0];
        const fileUrl = `file://${filePath}`;
        await window.createTab(fileUrl, true);
        return fileUrl;
      }
    );

    ipcMain.handle(RendererToMainEventsForBrowserIPC.SELECT_DOWNLOAD_FOLDER, async () => {
      const window = AppWindowManager.getActiveWindow();
      if (!window) return null;

      const result = await dialog.showOpenDialog(window.getBrowserWindowInstance(), {
        properties: ['openDirectory'],
        title: 'Select Downloads Folder',
        defaultPath: app.getPath('downloads'),
      });

      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0];
    });

    // Where downloads go when no folder has been chosen (Settings shows it).
    ipcMain.handle(RendererToMainEventsForBrowserIPC.GET_DEFAULT_DOWNLOAD_FOLDER, () => {
      return app.getPath('downloads');
    });
  }
}

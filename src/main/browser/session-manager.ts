import {
  DataStoreConstants,
  InAppUrls,
  SessionState,
  SessionWindowRecord,
} from '../../constants/app-constants';
import { DataStoreManager } from '../database/data-store-manager';
import { AppWindow } from './app-window';
import { AppWindowManager } from './app-window-manager';

// The session is the normal (never private) windows and their tabs, saved
// every 60 s, when the app starts quitting, and when the last normal window
// closes. Only a normal window that is open can change it: with none open, the
// one saved as the last of them closed stays until a normal window opens again.
export abstract class SessionManager {
  private static periodicSaveTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly PERIODIC_SAVE_INTERVAL_MS = 60 * 1000; // 60 seconds
  // Set when the app starts quitting (before-quit). The session saved then is
  // the one to restore: the windows closing one by one as the app quits
  // mustn't replace it with fewer windows, or with none.
  private static isQuitting = false;

  public static startPeriodicSave(): void {
    if (SessionManager.periodicSaveTimer) return;
    SessionManager.periodicSaveTimer = setInterval(() => {
      SessionManager.saveCurrentSession();
    }, SessionManager.PERIODIC_SAVE_INTERVAL_MS);
  }

  public static stopPeriodicSave(): void {
    if (SessionManager.periodicSaveTimer) {
      clearInterval(SessionManager.periodicSaveTimer);
      SessionManager.periodicSaveTimer = null;
    }
  }

  // before-quit. On macOS (Cmd+Q) the windows are still open here; on
  // Windows and Linux the app quits once the last window has closed, so there
  // are none left and the session saved as it closed stays.
  public static saveOnQuit(): void {
    SessionManager.stopPeriodicSave();
    if (SessionManager.isQuitting) return;
    SessionManager.isQuitting = true;
    SessionManager.saveCurrentSession();
  }

  // A window's 'close', before its tabs are torn down. Closing the last normal
  // window is how the app quits on Windows and Linux, and on macOS the app can
  // be quit later with no window open: either way its tabs must be saved now.
  // A window closed by closing its last tab has none, so the session is saved
  // empty and nothing is restored from it.
  public static saveOnWindowClose(closing: AppWindow): void {
    if (SessionManager.isQuitting || closing.isPrivate) return;
    const anotherNormalWindowOpen = AppWindowManager.getWindows().some(
      (win) => win !== closing && !win.isPrivate && !win.getBrowserWindowInstance()?.isDestroyed()
    );
    if (anotherNormalWindowOpen) return;
    SessionManager.saveWindows([closing]);
  }

  public static saveCurrentSession(): void {
    const normalWindows = AppWindowManager.getWindows().filter(
      (win) => !win.isPrivate && !win.getBrowserWindowInstance()?.isDestroyed()
    );
    // No normal window open: keep the session saved as the last one closed.
    if (normalWindows.length === 0) return;
    SessionManager.saveWindows(normalWindows);
  }

  private static saveWindows(windows: AppWindow[]): void {
    const sessionWindows: SessionWindowRecord[] = [];

    for (const win of windows) {
      const tabs = win.getTabs();
      const activeTabId = win.getActiveTabId();

      const filteredTabs: {
        url: string;
        title: string;
        faviconUrl: string | null;
        isPinned: boolean;
        isActive: boolean;
      }[] = [];
      for (const tab of tabs) {
        const url = tab.getUrl();
        if (!url || url === '' || url.startsWith(InAppUrls.PREFIX)) continue;
        filteredTabs.push({
          url,
          title: tab.getTitle(),
          // A local copy (never a remote URL), which the tab shows when it's
          // restored, until it loads.
          faviconUrl: tab.getFaviconUrl(),
          isPinned: tab.getIsPinned(),
          isActive: tab.getId() === activeTabId,
        });
      }

      if (filteredTabs.length === 0) continue;

      let activeTabIndex = filteredTabs.findIndex((t) => t.isActive);
      if (activeTabIndex === -1) activeTabIndex = 0;

      sessionWindows.push({
        tabs: filteredTabs.map((t) => ({
          url: t.url,
          title: t.title,
          faviconUrl: t.faviconUrl,
          isPinned: t.isPinned,
        })),
        activeTabIndex,
      });
    }

    if (sessionWindows.length === 0) {
      SessionManager.clearSession();
      return;
    }

    const sessionState: SessionState = {
      windows: sessionWindows,
      savedAt: Date.now(),
      restored: false,
    };

    DataStoreManager.set(DataStoreConstants.SESSION_STATE, sessionState);
  }

  public static getSavedSession(): SessionState | null {
    const data = DataStoreManager.get(DataStoreConstants.SESSION_STATE);
    if (!data || data.restored || !data.windows || data.windows.length === 0) {
      return null;
    }
    return data as SessionState;
  }

  public static markSessionRestored(): void {
    const data = DataStoreManager.get(DataStoreConstants.SESSION_STATE);
    if (data) {
      data.restored = true;
      DataStoreManager.set(DataStoreConstants.SESSION_STATE, data);
    }
  }

  public static clearSession(): void {
    DataStoreManager.set(DataStoreConstants.SESSION_STATE, null);
  }

  public static async restoreSession(): Promise<boolean> {
    const session = SessionManager.getSavedSession();
    if (!session) return false;

    for (const windowRecord of session.windows) {
      if (windowRecord.tabs.length === 0) continue;

      const newWindow = AppWindowManager.createWindow(false);
      await newWindow.whenReady();

      // Navigate the default tab to the first restored URL
      const defaultTabs = newWindow.getTabs();
      if (defaultTabs.length > 0) {
        defaultTabs[0].navigate(windowRecord.tabs[0].url);
      }

      // Create remaining tabs — active tab loads, others are suspended
      for (let i = 1; i < windowRecord.tabs.length; i++) {
        const tabRecord = windowRecord.tabs[i];
        if (i === windowRecord.activeTabIndex) {
          await newWindow.createTab(tabRecord.url, false);
        } else {
          newWindow.createSuspendedTab(
            tabRecord.url,
            tabRecord.title || 'Restored Tab',
            tabRecord.faviconUrl
          );
        }
      }

      // Re-apply pinned state. Tabs were created in record order (default tab
      // for record 0, then the rest), so getTabs() lines up index-for-index
      // with windowRecord.tabs. The renderer pins and reorders on each event.
      const allTabs = newWindow.getTabs();
      for (let i = 0; i < windowRecord.tabs.length && i < allTabs.length; i++) {
        if (windowRecord.tabs[i].isPinned) {
          newWindow.setTabPinned(allTabs[i].getId(), true);
        }
      }

      // Activate the correct tab
      if (windowRecord.activeTabIndex < allTabs.length) {
        newWindow.activateTab(allTabs[windowRecord.activeTabIndex].getId());
      }
    }

    SessionManager.markSessionRestored();
    return true;
  }
}

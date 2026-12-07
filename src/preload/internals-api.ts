import { contextBridge, ipcRenderer } from 'electron';
import {
  MainToRendererEventsForBrowserIPC,
  RendererToMainEventsForBrowserIPC,
  RendererToMainEventsForDataStoreIPC,
} from '../constants/app-constants';
import type { TabDragInfo, TabDragOutcome } from '../types/tab-drag-types';

// A button or link clicked with the mouse gives up focus afterwards, as on
// macOS. Chromium would leave it focused, and the next key that isn't a
// shortcut (Shift as a screenshot starts, Esc, an arrow) would then show its
// focus ring. Keyboard use is untouched: Tab still shows the ring, and Enter
// or Space (a click with detail 0) leaves focus where it is. This preload
// runs in the chrome, the overlay and every built-in page.
function releaseFocusAfterMouseClicks(): void {
  window.addEventListener(
    'click',
    (event) => {
      if (event.detail === 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const control = target?.closest('button, a[href], [role="button"], [role="tab"]');
      if (!(control instanceof HTMLElement)) return;
      // After the page's own handlers, which may move focus on purpose.
      setTimeout(() => {
        if (document.activeElement === control) control.blur();
      });
    },
    true
  );
}

export function init() {
  releaseFocusAfterMouseClicks();
  const appWindowId = process.argv.find((arg) => arg.startsWith('--app-window-id='))?.split('=')[1];
  const tabId = process.argv.find((arg) => arg.startsWith('--tab-id='))?.split('=')[1];
  const isPrivate =
    process.argv.find((arg) => arg.startsWith('--is-private='))?.split('=')[1] === 'true' || false;
  const platform = process.platform;
  // Only the browser chrome gets this flag: its macOS title bar is mirrored.
  const isTitleBarRtl =
    process.argv.find((arg) => arg.startsWith('--titlebar-rtl='))?.split('=')[1] === 'true';

  contextBridge.exposeInMainWorld('DataStoreAPI', {
    appWindowId: appWindowId,
    isPrivate,
    platform,
    get: (storeName: string): Promise<any> => {
      return ipcRenderer.invoke(RendererToMainEventsForDataStoreIPC.STORE_GET, storeName);
    },
    set: async (storeName: string, value: any): Promise<any> => {
      return ipcRenderer.invoke(RendererToMainEventsForDataStoreIPC.STORE_SET, storeName, value);
    },
  });

  contextBridge.exposeInMainWorld('BrowserAPI', {
    appWindowId: appWindowId,
    isPrivate,
    platform,
    isTitleBarRtl,
    tabId: tabId,
    createTab: async (appWindowId: string, url: string, activateNewTab: boolean) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.CREATE_TAB,
        appWindowId,
        url,
        activateNewTab
      );
    },
    activateTab: async (appWindowId: string, tabId: string, isUserInitiated: boolean) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.ACTIVATE_TAB,
        appWindowId,
        tabId,
        isUserInitiated
      );
    },
    closeTab: async (appWindowId: string, tabId: string, isUserInitiated: boolean) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.CLOSE_TAB,
        appWindowId,
        tabId,
        isUserInitiated
      );
    },
    getActiveAppWindowId: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GET_ACTIVE_APP_WINDOW_ID);
    },
    navigate: async (appWindowId: string, tabId: string, url: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.NAVIGATE,
        appWindowId,
        tabId,
        url
      );
    },
    goBack: async (appWindowId: string, tabId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GO_BACK, appWindowId, tabId);
    },
    goForward: async (appWindowId: string, tabId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GO_FORWARD, appWindowId, tabId);
    },
    refreshTab: async (appWindowId: string, tabId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.REFRESH, appWindowId, tabId);
    },
    hardReloadTab: async (appWindowId: string, tabId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.HARD_RELOAD, appWindowId, tabId);
    },
    stopLoadingTab: async (appWindowId: string, tabId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.STOP_LOADING, appWindowId, tabId);
    },
    addBookmark: async (appWindowId: string, title: string, url: string, type?: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.ADD_BOOKMARK,
        appWindowId,
        title,
        url,
        type
      );
    },
    removeBookmark: async (appWindowId: string, bookmarkId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REMOVE_BOOKMARK,
        appWindowId,
        bookmarkId
      );
    },
    removeAllBookmarks: async (appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REMOVE_ALL_BOOKMARKS,
        appWindowId
      );
    },
    fetchBookmarks: async (
      appWindowId: string,
      searchTerm: string,
      limit: number,
      offset: number
    ) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_BOOKMARK,
        appWindowId,
        searchTerm,
        limit,
        offset
      );
    },
    updateBookmarkType: async (appWindowId: string, bookmarkId: string, type: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.UPDATE_BOOKMARK_TYPE,
        appWindowId,
        bookmarkId,
        type
      );
    },
    fetchBookmarksWithStats: async (
      appWindowId: string,
      type: string,
      searchTerm: string,
      limit: number,
      offset: number
    ) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_BOOKMARKS_WITH_STATS,
        appWindowId,
        type,
        searchTerm,
        limit,
        offset
      );
    },
    removeDownload: async (appWindowId: string, downloadId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REMOVE_DOWNLOAD,
        appWindowId,
        downloadId
      );
    },
    removeAllDownloads: async (appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REMOVE_ALL_DOWNLOADS,
        appWindowId
      );
    },
    fetchDownloads: async (
      appWindowId: string,
      searchTerm: string,
      limit: number,
      offset: number
    ) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_DOWNLOAD,
        appWindowId,
        searchTerm,
        limit,
        offset
      );
    },
    fetchActiveDownloads: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.FETCH_ACTIVE_DOWNLOADS);
    },
    pauseDownload: async (downloadId: string, appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.PAUSE_DOWNLOAD,
        downloadId,
        appWindowId
      );
    },
    resumeDownload: async (downloadId: string, appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.RESUME_DOWNLOAD,
        downloadId,
        appWindowId
      );
    },
    cancelDownload: async (downloadId: string, appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.CANCEL_DOWNLOAD,
        downloadId,
        appWindowId
      );
    },
    openDownloadedFile: async (filePath: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.OPEN_DOWNLOADED_FILE, filePath);
    },
    showItemInFolder: async (filePath: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.SHOW_ITEM_IN_FOLDER, filePath);
    },
    selectDownloadFolder: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.SELECT_DOWNLOAD_FOLDER);
    },
    getDefaultDownloadFolder: async (): Promise<string> => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GET_DEFAULT_DOWNLOAD_FOLDER);
    },
    removeBrowsingHistory: async (appWindowId: string, historyId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REMOVE_BROWSING_HISTORY,
        appWindowId,
        historyId
      );
    },
    removeAllBrowsingHistory: async (appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REMOVE_ALL_BROWSING_HISTORY,
        appWindowId
      );
    },
    fetchBrowsingHistory: async (
      appWindowId: string,
      searchTerm: string,
      limit: number,
      offset: number
    ) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_BROWSING_HISTORY,
        appWindowId,
        searchTerm,
        limit,
        offset
      );
    },
    fetchTopSites: async (appWindowId: string, limit?: number) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_TOP_SITES,
        appWindowId,
        limit
      );
    },
    fetchBrowsingHistoryStats: async (appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_BROWSING_HISTORY_STATS,
        appWindowId
      );
    },
    fetchBrowsingHistorySummary: async (
      appWindowId: string,
      since: string | null,
      limit?: number
    ) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_BROWSING_HISTORY_SUMMARY,
        appWindowId,
        since,
        limit
      );
    },
    handleFileSelection: async (appWindowId: string, tabId: string, extensions: string[]) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.HANDLE_FILE_SELECTION,
        appWindowId,
        tabId,
        extensions
      );
    },
    openPdfFile: async (appWindowId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.OPEN_PDF_FILE, appWindowId);
    },
    updateBrowserViewBounds: async (
      appWindowId: string,
      bounds: { x: number; y: number; width: number; height: number }
    ) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.UPDATE_BROWSER_VIEW_BOUNDS,
        appWindowId,
        bounds
      );
    },
    closeAppWindow: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.CLOSE_WINDOW, appWindowId);
    },
    toggleFullScreenAppWindow: (appWindowId: string) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.TOGGLE_FULLSCREEN_WINDOW,
        appWindowId
      );
    },
    showOptionsMenu: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.SHOW_OPTIONS_MENU, appWindowId);
    },
    hideOptionsMenu: async (appWindowId: string, returnFocus = false) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.HIDE_OPTIONS_MENU,
        appWindowId,
        returnFocus
      );
    },
    showCommandKOverlay: async (appWindowId: string) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.SHOW_COMMAND_K_OVERLAY,
        appWindowId
      );
    },
    hideCommandKOverlay: async (appWindowId: string) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.HIDE_COMMAND_K_OVERLAY,
        appWindowId
      );
    },
    showUrlAutocompleteOverlay: (appWindowId: string, data: any) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.SHOW_URL_AUTOCOMPLETE_OVERLAY,
        appWindowId,
        data
      );
    },
    updateUrlAutocompleteOverlay: (appWindowId: string, data: any) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.UPDATE_URL_AUTOCOMPLETE_OVERLAY,
        appWindowId,
        data
      );
    },
    hideUrlAutocompleteOverlay: (appWindowId: string) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.HIDE_URL_AUTOCOMPLETE_OVERLAY,
        appWindowId
      );
    },
    dismissUrlAutocompleteOverlay: (
      appWindowId: string,
      press: {
        x: number;
        y: number;
        button: number;
        shiftKey: boolean;
        ctrlKey: boolean;
        altKey: boolean;
        metaKey: boolean;
      }
    ) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.DISMISS_URL_AUTOCOMPLETE_OVERLAY,
        appWindowId,
        press
      );
    },
    sendUrlAutocompleteResultClicked: (appWindowId: string, data: any) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.URL_AUTOCOMPLETE_RESULT_CLICKED,
        appWindowId,
        data
      );
    },
    onUrlAutocompleteResultForwarded: (callback: (data: any) => void) => {
      ipcRenderer.on(
        MainToRendererEventsForBrowserIPC.URL_AUTOCOMPLETE_RESULT_FORWARDED,
        (_event, data) => callback(data)
      );
    },
    onUrlAutocompleteUpdate: (callback: (data: any) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.URL_AUTOCOMPLETE_UPDATE, (_event, data) =>
        callback(data)
      );
    },
    showCommandOOverlay: async (appWindowId: string) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.SHOW_COMMAND_O_OVERLAY,
        appWindowId
      );
    },
    hideCommandOOverlay: async (appWindowId: string) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.HIDE_COMMAND_O_OVERLAY,
        appWindowId
      );
    },
    fetchAllWindowsTabs: async (isPrivate: boolean) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_ALL_WINDOWS_TABS,
        isPrivate
      );
    },
    moveTabToWindow: async (sourceWindowId: string, tabId: string, targetWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.MOVE_TAB_TO_WINDOW,
        sourceWindowId,
        tabId,
        targetWindowId
      );
    },
    reorderTabs: async (windowId: string, orderedIds: string[]) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REORDER_TABS,
        windowId,
        orderedIds
      );
    },
    // A tab dragged out of the strip (see TabDragManager): main shows it
    // following the pointer and finds the window it's over.
    tabDragStart: (appWindowId: string, tabId: string, info: TabDragInfo) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.TAB_DRAG_START, appWindowId, tabId, info);
    },
    tabDragMove: (appWindowId: string, tabId: string, detached: boolean) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.TAB_DRAG_MOVE,
        appWindowId,
        tabId,
        detached
      );
    },
    tabDragEnd: (appWindowId: string, tabId: string, outcome: TabDragOutcome) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.TAB_DRAG_END, appWindowId, tabId, outcome);
    },
    tabDragDrop: (appWindowId: string, index: number) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.TAB_DRAG_DROP, appWindowId, index);
    },
    reportTabDropIndex: (appWindowId: string, index: number) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.TAB_DROP_INDEX, appWindowId, index);
    },
    showFindInPage: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.SHOW_FIND_IN_PAGE, appWindowId);
    },
    hideFindInPage: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.HIDE_FIND_IN_PAGE, appWindowId);
    },
    findInPage: async (appWindowId: string, text: string, options?: { matchCase?: boolean }) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.FIND_IN_PAGE,
        appWindowId,
        text,
        options
      );
    },
    findInPageNext: async (
      appWindowId: string,
      text: string,
      options?: { matchCase?: boolean }
    ) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.FIND_IN_PAGE_NEXT,
        appWindowId,
        text,
        options
      );
    },
    findInPagePrevious: async (
      appWindowId: string,
      text: string,
      options?: { matchCase?: boolean }
    ) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.FIND_IN_PAGE_PREVIOUS,
        appWindowId,
        text,
        options
      );
    },
    stopFindInPage: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.STOP_FIND_IN_PAGE, appWindowId);
    },
    createNewAppWindow: async () => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.CREATE_NEW_APP_WINDOW, {});
    },
    createNewPrivateAppWindow: async () => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.CREATE_NEW_PRIVATE_APP_WINDOW, {});
    },
    printPage: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.PRINT_PAGE, appWindowId);
    },
    toggleDevTools: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.TOGGLE_DEV_TOOLS, appWindowId);
    },
    zoomIn: async (appWindowId: string): Promise<number> => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.ZOOM_IN, appWindowId);
    },
    zoomOut: async (appWindowId: string): Promise<number> => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.ZOOM_OUT, appWindowId);
    },
    resetZoom: async (appWindowId: string): Promise<number> => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.ZOOM_RESET, appWindowId);
    },
    getZoomFactor: async (appWindowId: string): Promise<number> => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GET_ZOOM_FACTOR, appWindowId);
    },
    showTabContextMenu: (appWindowId: string, tabId: string, isPinned: boolean) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.SHOW_TAB_CONTEXT_MENU,
        appWindowId,
        tabId,
        isPinned
      );
    },
    showSSLInfo: (
      appWindowId: string,
      data: { sslStatus: string; sslDetails: any; url: string }
    ) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.SHOW_SSL_INFO, appWindowId, data);
    },
    hideSSLInfo: (appWindowId: string) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.HIDE_SSL_INFO, appWindowId);
    },
    showBlockedPopups: (appWindowId: string) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.SHOW_BLOCKED_POPUPS, appWindowId);
    },
    hideBlockedPopups: (appWindowId: string) => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.HIDE_BLOCKED_POPUPS, appWindowId);
    },
    openBlockedPopup: (appWindowId: string, tabId: string, popupId: string) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.OPEN_BLOCKED_POPUP,
        appWindowId,
        tabId,
        popupId
      );
    },
    alwaysAllowPopups: (appWindowId: string, tabId: string, site: string) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.ALWAYS_ALLOW_POPUPS,
        appWindowId,
        tabId,
        site
      );
    },
    showAboutPanel: async () => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.SHOW_ABOUT_PANEL);
    },
    getAboutInfo: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GET_ABOUT_INFO);
    },
    getSearchUrl: async (searchTerm: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GET_SEARCH_URL, searchTerm);
    },
    fetchOpenTabs: async (appWindowId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.FETCH_OPEN_TABS, appWindowId);
    },
    fetchRecentlyClosedTabs: async (appWindowId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.FETCH_RECENTLY_CLOSED_TABS,
        appWindowId
      );
    },
    restoreClosedTab: async (appWindowId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.RESTORE_CLOSED_TAB, appWindowId);
    },
    restoreClosedTabByIndex: async (appWindowId: string, index: number) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.RESTORE_CLOSED_TAB_BY_INDEX,
        appWindowId,
        index
      );
    },
    fetchClosedWindows: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.FETCH_CLOSED_WINDOWS);
    },
    restoreClosedWindow: async (index: number) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.RESTORE_CLOSED_WINDOW, index);
    },
    fetchSessionState: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.FETCH_SESSION_STATE);
    },
    restorePreviousSession: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.RESTORE_PREVIOUS_SESSION);
    },
    toggleReaderMode: async (appWindowId: string, tabId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.TOGGLE_READER_MODE,
        appWindowId,
        tabId
      );
    },
    downloadCurrentPdf: async (appWindowId: string, tabId: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.DOWNLOAD_CURRENT_PDF,
        appWindowId,
        tabId
      );
    },
    applySettings: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.APPLY_SETTINGS);
    },
    clearBrowsingData: async (options: any) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.CLEAR_BROWSING_DATA, options);
    },
    getCookieCount: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GET_COOKIE_COUNT);
    },
    getStorageEstimate: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.GET_STORAGE_ESTIMATE);
    },

    // Event listeners
    onNewTabCreated: (
      callback: (tab: {
        id: string;
        url: string;
        title: string;
        index?: number;
        faviconUrl?: string | null;
      }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.NEW_TAB_CREATED, (_event, tab) =>
        callback(tab)
      );
    },
    onTabActivated: (callback: (tab: { id: string; url: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_ACTIVATED, (_event, tab) =>
        callback(tab)
      );
    },
    onTabClosed: (callback: (data: { id: string; nextActivatedByMain?: boolean }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_CLOSED, (_event, data) =>
        callback(data)
      );
    },
    onTabTitleUpdated: (callback: (data: { id: string; title: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_TITLE_UPDATED, (_event, data) =>
        callback(data)
      );
    },
    onTabFaviconUpdated: (callback: (data: { id: string; faviconUrl: string | null }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_FAVICON_UPDATED, (_event, data) =>
        callback(data)
      );
    },
    onTabUrlUpdated: (
      callback: (data: {
        id: string;
        url: string;
        isBookmark: boolean;
        bookmarkId: string | null;
        bookmarkType: 'reference' | 'queue' | null;
        canGoBack: boolean;
        canGoForward: boolean;
      }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_URL_UPDATED, (_event, data) =>
        callback(data)
      );
    },
    onTabBackForwardUpdated: (
      callback: (data: { id: string; canGoBack: boolean; canGoForward: boolean }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_BACK_FORWARD_UPDATED, (_event, data) =>
        callback(data)
      );
    },
    onNavigationFailed: (
      callback: (data: {
        id: string;
        url: string;
        isBookmark: boolean;
        bookmarkId: string | null;
        bookmarkType: 'reference' | 'queue' | null;
        canGoBack: boolean;
        canGoForward: boolean;
      }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.NAVIGATION_FAILED, (_event, data) =>
        callback(data)
      );
    },
    onDownloadStarted: (
      callback: (data: {
        downloadId: string;
        dbRecordId: string;
        fileName: string;
        totalBytes: number;
      }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.DOWNLOAD_STARTED, (_event, data) =>
        callback(data)
      );
    },
    onDownloadProgress: (
      callback: (data: { downloadId: string; receivedBytes: number; totalBytes: number }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.DOWNLOAD_PROGRESS, (_event, data) =>
        callback(data)
      );
    },
    onDownloadCompleted: (
      callback: (data: {
        downloadId: string;
        state: string;
        fileName: string;
        dbRecordId: string;
      }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.DOWNLOAD_COMPLETED, (_event, data) =>
        callback(data)
      );
    },
    onDownloadPaused: (callback: (data: { downloadId: string; fileName: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.DOWNLOAD_PAUSED, (_event, data) =>
        callback(data)
      );
    },
    onDownloadResumed: (callback: (data: { downloadId: string; fileName: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.DOWNLOAD_RESUMED, (_event, data) =>
        callback(data)
      );
    },
    onReaderModeAvailabilityChanged: (
      callback: (data: { id: string; isEligible: boolean }) => void
    ) => {
      ipcRenderer.on(
        MainToRendererEventsForBrowserIPC.READER_MODE_AVAILABILITY_CHANGED,
        (_event, data) => callback(data)
      );
    },
    onReaderModeStateChanged: (callback: (data: { id: string; isActive: boolean }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.READER_MODE_STATE_CHANGED, (_event, data) =>
        callback(data)
      );
    },
    onFindInPageResult: (
      callback: (data: {
        activeMatchOrdinal: number;
        matches: number;
        finalUpdate: boolean;
      }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.FIND_IN_PAGE_RESULT, (_event, data) =>
        callback(data)
      );
    },
    onShowFindInPageBar: (callback: (data?: { searchText?: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.SHOW_FIND_IN_PAGE_BAR, (_event, data) =>
        callback(data)
      );
    },
    onHideFindInPageBar: (callback: () => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.HIDE_FIND_IN_PAGE_BAR, () => callback());
    },
    onShowPermissionStrip: (callback: (data: any) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.SHOW_PERMISSION_STRIP, (_event, data) =>
        callback(data)
      );
    },
    onHidePermissionStrip: (callback: () => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.HIDE_PERMISSION_STRIP, () => callback());
    },
    onShowOverlayPanel: (callback: (data: { type: string; data?: any }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.SHOW_OVERLAY_PANEL, (_event, data) =>
        callback(data)
      );
    },
    onHideOverlayPanel: (callback: (data: { type: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.HIDE_OVERLAY_PANEL, (_event, data) =>
        callback(data)
      );
    },
    signalOverlayRendererReady: () => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.OVERLAY_RENDERER_READY);
    },
    onTabLoadingChanged: (callback: (data: { id: string; isLoading: boolean }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_LOADING_CHANGED, (_event, data) =>
        callback(data)
      );
    },
    onTabMutedChanged: (callback: (data: { id: string; isMuted: boolean }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_MUTED_CHANGED, (_event, data) =>
        callback(data)
      );
    },
    onBrowserSettingsChanged: (callback: (data: { keys: string[] }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.BROWSER_SETTINGS_CHANGED, (_event, data) =>
        callback(data)
      );
    },
    onTabBlockedPopupsChanged: (callback: (data: { id: string; count: number }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_BLOCKED_POPUPS_CHANGED, (_event, data) =>
        callback(data)
      );
    },
    onTabPinned: (callback: (data: { id: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_PINNED, (_event, data) =>
        callback(data)
      );
    },
    onTabUnpinned: (callback: (data: { id: string }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_UNPINNED, (_event, data) =>
        callback(data)
      );
    },
    onTabsReordered: (callback: (data: { order: string[] }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TABS_REORDERED, (_event, data) =>
        callback(data)
      );
    },
    onTabDragHover: (callback: (data: { x: number; isPinned: boolean }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_DRAG_HOVER, (_event, data) =>
        callback(data)
      );
    },
    onTabDragLeave: (callback: () => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_DRAG_LEAVE, () => callback());
    },
    onTabDragActive: (callback: (data: { active: boolean; isPinned: boolean }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.TAB_DRAG_ACTIVE, (_event, data) =>
        callback(data)
      );
    },
    onFullScreenChanged: (callback: (data: { isFullScreen: boolean }) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.FULLSCREEN_CHANGED, (_event, data) =>
        callback(data)
      );
    },
    onOverlayVisibilityChanged: (
      callback: (data: { type: string; visible: boolean; returnFocus?: boolean }) => void
    ) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.OVERLAY_VISIBILITY_CHANGED, (_event, data) =>
        callback(data)
      );
    },
    onFocusUrlBar: (callback: () => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.FOCUS_URL_BAR, () => callback());
    },
    // Permission system
    respondToPermissionPrompt: (appWindowId: string, requestId: string, decision: string) => {
      ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.PERMISSION_PROMPT_RESPONSE,
        appWindowId,
        requestId,
        decision
      );
    },
    onPermissionPromptShow: (callback: (data: any) => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.SHOW_PERMISSION_PROMPT, (_event, data) =>
        callback(data)
      );
    },
    signalPermissionPromptReady: () => {
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.PERMISSION_PROMPT_READY);
    },
    onPermissionPromptHide: (callback: () => void) => {
      ipcRenderer.on(MainToRendererEventsForBrowserIPC.HIDE_PERMISSION_PROMPT, () => callback());
    },
    fetchPermissions: async (searchTerm?: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.FETCH_PERMISSIONS, searchTerm);
    },
    removePermission: async (permissionId: string) => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.REMOVE_PERMISSION, permissionId);
    },
    removeAllPermissionsForOrigin: async (origin: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.REMOVE_ALL_PERMISSIONS_FOR_ORIGIN,
        origin
      );
    },
    clearAllPermissions: async () => {
      return ipcRenderer.invoke(RendererToMainEventsForBrowserIPC.CLEAR_ALL_PERMISSIONS);
    },
    updatePermissionDecision: async (permissionId: string, decision: string) => {
      return ipcRenderer.invoke(
        RendererToMainEventsForBrowserIPC.UPDATE_PERMISSION_DECISION,
        permissionId,
        decision
      );
    },

    // Issue report
    showIssueReport: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.SHOW_ISSUE_REPORT, appWindowId);
    },
    hideIssueReport: async (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.HIDE_ISSUE_REPORT, appWindowId);
    },

    // Alert / confirm / prompt overlay
    respondToDialog: (
      appWindowId: string,
      requestId: string,
      response: { confirmed: boolean; value?: string }
    ) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.DIALOG_RESPONSE,
        appWindowId,
        requestId,
        response
      );
    },
    hideAlertOverlay: (appWindowId: string) => {
      return ipcRenderer.send(RendererToMainEventsForBrowserIPC.HIDE_ALERT_OVERLAY, appWindowId);
    },

    // Basic auth overlay
    respondToBasicAuth: (
      appWindowId: string,
      requestId: string,
      creds: { username: string; password: string } | null
    ) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.BASIC_AUTH_RESPONSE,
        appWindowId,
        requestId,
        creds
      );
    },
    hideBasicAuthOverlay: (appWindowId: string) => {
      return ipcRenderer.send(
        RendererToMainEventsForBrowserIPC.HIDE_BASIC_AUTH_OVERLAY,
        appWindowId
      );
    },
  });
}

init();

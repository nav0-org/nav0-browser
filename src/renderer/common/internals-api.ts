import type { BrowsingHistorySummary } from '../../types/browsing-history-record';
import type { TabDragInfo, TabDragOutcome } from '../../types/tab-drag-types';

export {};

declare global {
  interface Window {
    DataStoreAPI: {
      get: (storeName: string) => Promise<any>;
      set: (storeName: string, value: any) => Promise<boolean>;
    };
  }
}

declare global {
  interface Window {
    BrowserAPI: {
      appWindowId: string;
      isPrivate: boolean;
      platform: string;
      isTitleBarRtl: boolean;
      tabId: string;
      createTab: (appWindowId: string, url: string, activateNewTab: boolean) => any;
      activateTab: (appWindowId: string, tabId: string, isUserInitiated: boolean) => any;
      closeTab: (appWindowId: string, tabId: string, isUserInitiated: boolean) => any;
      getActiveAppWindowId: () => Promise<string>;
      navigate: (appWindowId: string, tabId: string, url: string) => Promise<any>;
      goBack: (appWindowId: string, tabId: string) => Promise<any>;
      goForward: (appWindowId: string, tabId: string) => Promise<any>;
      refreshTab: (appWindowId: string, tabId: string) => Promise<any>;
      hardReloadTab: (appWindowId: string, tabId: string) => Promise<any>;
      stopLoadingTab: (appWindowId: string, tabId: string) => Promise<any>;
      addBookmark: (appWindowId: string, title: string, url: string, type?: string) => Promise<any>;
      removeBookmark: (appWindowId: string, bookmarkId: string) => Promise<any>;
      removeAllBookmarks: (appWindowId: string) => Promise<any>;
      fetchBookmarks: (
        appWindowId: string,
        searchTerm: string,
        limit: number,
        offset: number
      ) => Promise<any>;
      updateBookmarkType: (appWindowId: string, bookmarkId: string, type: string) => Promise<any>;
      fetchBookmarksWithStats: (
        appWindowId: string,
        type: string,
        searchTerm: string,
        limit: number,
        offset: number
      ) => Promise<any>;
      removeDownload: (appWindowId: string, downloadId: string) => Promise<any>;
      removeAllDownloads: (appWindowId: string) => Promise<any>;
      fetchDownloads: (
        appWindowId: string,
        searchTerm: string,
        limit: number,
        offset: number
      ) => Promise<any>;
      fetchActiveDownloads: () => Promise<
        Array<{
          downloadId: string;
          fileName: string;
          receivedBytes: number;
          totalBytes: number;
          state: string;
          dbRecordId: string;
        }>
      >;
      pauseDownload: (downloadId: string, appWindowId: string) => Promise<boolean>;
      resumeDownload: (downloadId: string, appWindowId: string) => Promise<boolean>;
      cancelDownload: (downloadId: string, appWindowId: string) => Promise<boolean>;
      openDownloadedFile: (filePath: string) => Promise<string>;
      showItemInFolder: (filePath: string) => Promise<void>;
      getDefaultDownloadFolder: () => Promise<string>;
      removeBrowsingHistory: (appWindowId: string, historyId: string) => Promise<any>;
      removeAllBrowsingHistory: (appWindowId: string) => Promise<any>;
      fetchBrowsingHistory: (
        appWindowId: string,
        searchTerm: string,
        limit: number,
        offset: number
      ) => Promise<any>;
      fetchBrowsingHistoryStats: (
        appWindowId: string
      ) => Promise<Array<{ date: string; count: number; activeDuration: number }>>;
      fetchBrowsingHistorySummary: (
        appWindowId: string,
        since: string | null,
        limit?: number
      ) => Promise<BrowsingHistorySummary>;
      fetchTopSites: (
        appWindowId: string,
        limit?: number
      ) => Promise<Array<{ url: string; title: string; faviconUrl: string; visits: number }>>;
      handleFileSelection: (
        appWindowId: string,
        tabId: string,
        extensions: string[]
      ) => Promise<string[] | null>;
      openPdfFile: (appWindowId: string) => Promise<string | null>;

      updateBrowserViewBounds: (
        appWindowId: string,
        bounds: { x: number; y: number; width: number; height: number }
      ) => Promise<any>;
      closeAppWindow: (appWindowId: string) => Promise<any>;
      toggleFullScreenAppWindow: (appWindowId: string) => void;
      createNewAppWindow: () => Promise<any>;
      createNewPrivateAppWindow: () => Promise<any>;

      showOptionsMenu: (appWindowId: string) => Promise<any>;
      hideOptionsMenu: (appWindowId: string, returnFocus?: boolean) => Promise<any>;

      showCommandKOverlay: (appWindowId: string) => Promise<any>;
      hideCommandKOverlay: (appWindowId: string) => Promise<any>;
      showCommandOOverlay: (appWindowId: string) => Promise<any>;
      hideCommandOOverlay: (appWindowId: string) => Promise<any>;
      showUrlAutocompleteOverlay: (appWindowId: string, data: any) => void;
      updateUrlAutocompleteOverlay: (appWindowId: string, data: any) => void;
      hideUrlAutocompleteOverlay: (appWindowId: string) => void;
      // A press in the dropdown's shadow margin (x, y in the overlay view):
      // closes the dropdown and passes the press on to what lies beneath.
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
      ) => void;
      sendUrlAutocompleteResultClicked: (appWindowId: string, data: any) => void;
      onUrlAutocompleteResultForwarded: (callback: (data: any) => void) => void;
      onUrlAutocompleteUpdate: (callback: (data: any) => void) => void;
      fetchAllWindowsTabs: (isPrivate: boolean) => Promise<
        Array<{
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
        }>
      >;
      moveTabToWindow: (
        sourceWindowId: string,
        tabId: string,
        targetWindowId: string
      ) => Promise<{ success: boolean }>;
      reorderTabs: (windowId: string, orderedIds: string[]) => Promise<{ success: boolean }>;
      tabDragStart: (appWindowId: string, tabId: string, info: TabDragInfo) => void;
      tabDragMove: (appWindowId: string, tabId: string, detached: boolean) => void;
      tabDragEnd: (appWindowId: string, tabId: string, outcome: TabDragOutcome) => void;
      tabDragDrop: (appWindowId: string, index: number) => void;
      reportTabDropIndex: (appWindowId: string, index: number) => void;
      getAboutInfo: () => Promise<{
        appVersion: string;
        isPackaged: boolean;
        electronVersion: string;
        chromiumVersion: string;
        nodeVersion: string;
        v8Version: string;
        platform: string;
        arch: string;
        osVersion: string;
        appPath: string;
        executableChecksum: string;
        asarChecksum: string;
      }>;
      showFindInPage: (appWindowId: string) => Promise<any>;
      hideFindInPage: (appWindowId: string) => Promise<any>;
      findInPage: (
        appWindowId: string,
        text: string,
        options?: { matchCase?: boolean }
      ) => Promise<any>;
      findInPageNext: (
        appWindowId: string,
        text: string,
        options?: { matchCase?: boolean }
      ) => Promise<any>;
      findInPagePrevious: (
        appWindowId: string,
        text: string,
        options?: { matchCase?: boolean }
      ) => Promise<any>;
      stopFindInPage: (appWindowId: string) => Promise<any>;
      printPage: (appWindowId: string) => Promise<any>;
      toggleDevTools: (appWindowId: string) => Promise<any>;
      zoomIn: (appWindowId: string) => Promise<number>;
      zoomOut: (appWindowId: string) => Promise<number>;
      resetZoom: (appWindowId: string) => Promise<number>;
      getZoomFactor: (appWindowId: string) => Promise<number>;
      showTabContextMenu: (appWindowId: string, tabId: string, isPinned: boolean) => void;
      showAboutPanel: () => Promise<any>;
      getSearchUrl: (searchTerm: string) => Promise<string>;
      fetchOpenTabs: (
        appWindowId: string
      ) => Promise<Array<{ id: string; title: string; url: string; faviconUrl: string | null }>>;
      fetchRecentlyClosedTabs: (
        appWindowId: string
      ) => Promise<
        Array<{ url: string; title: string; faviconUrl: string | null; closedAt: number }>
      >;
      restoreClosedTab: (
        appWindowId: string
      ) => Promise<{ id: string; title: string; url: string } | null>;
      restoreClosedTabByIndex: (
        appWindowId: string,
        index: number
      ) => Promise<{ id: string; title: string; url: string } | null>;
      fetchClosedWindows: () => Promise<
        Array<{ tabCount: number; tabs: Array<{ url: string; title: string }>; closedAt: number }>
      >;
      restoreClosedWindow: (index: number) => Promise<{ ok: boolean } | null>;
      fetchSessionState: () => Promise<{
        windowCount: number;
        totalTabCount: number;
        savedAt: number;
      } | null>;
      restorePreviousSession: () => Promise<{ ok: boolean } | null>;
      toggleReaderMode: (appWindowId: string, tabId: string) => Promise<any>;
      downloadCurrentPdf: (appWindowId: string, tabId: string) => Promise<any>;
      // Event listeners
      onNewTabCreated: (
        callback: (tab: {
          id: string;
          url: string;
          title: string;
          index?: number;
          faviconUrl?: string | null;
        }) => void
      ) => void;
      onTabActivated: (callback: (tab: { id: string; url: string }) => void) => void;
      onTabClosed: (
        callback: (data: { id: string; nextActivatedByMain?: boolean }) => void
      ) => void;
      onTabTitleUpdated: (callback: (data: { id: string; title: string }) => void) => void;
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
      ) => void;
      onTabFaviconUpdated: (
        callback: (data: { id: string; faviconUrl: string | null }) => void
      ) => void;
      onTabBackForwardUpdated: (
        callback: (data: { id: string; canGoBack: boolean; canGoForward: boolean }) => void
      ) => void;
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
      ) => void;
      onDownloadStarted: (
        callback: (data: {
          downloadId: string;
          dbRecordId: string;
          fileName: string;
          totalBytes: number;
        }) => void
      ) => void;
      onDownloadProgress: (
        callback: (data: { downloadId: string; receivedBytes: number; totalBytes: number }) => void
      ) => void;
      onDownloadCompleted: (
        callback: (data: {
          downloadId: string;
          state: string;
          fileName: string;
          dbRecordId: string;
        }) => void
      ) => void;
      onDownloadPaused: (
        callback: (data: { downloadId: string; fileName: string }) => void
      ) => void;
      onDownloadResumed: (
        callback: (data: { downloadId: string; fileName: string }) => void
      ) => void;
      onReaderModeAvailabilityChanged: (
        callback: (data: { id: string; isEligible: boolean }) => void
      ) => void;
      onReaderModeStateChanged: (
        callback: (data: { id: string; isActive: boolean }) => void
      ) => void;
      onFindInPageResult: (
        callback: (data: {
          activeMatchOrdinal: number;
          matches: number;
          finalUpdate: boolean;
        }) => void
      ) => void;
      onShowFindInPageBar: (callback: (data?: { searchText?: string }) => void) => void;
      onHideFindInPageBar: (callback: () => void) => void;
      onShowPermissionStrip: (callback: (data: any) => void) => void;
      onHidePermissionStrip: (callback: () => void) => void;
      onShowOverlayPanel: (callback: (data: { type: string; data?: any }) => void) => void;
      onHideOverlayPanel: (callback: (data: { type: string }) => void) => void;
      signalOverlayRendererReady: () => void;
      onTabLoadingChanged: (callback: (data: { id: string; isLoading: boolean }) => void) => void;
      onTabMutedChanged: (callback: (data: { id: string; isMuted: boolean }) => void) => void;
      onTabBlockedPopupsChanged: (callback: (data: { id: string; count: number }) => void) => void;
      // Built-in pages: main changed these browser-settings keys itself.
      onBrowserSettingsChanged: (callback: (data: { keys: string[] }) => void) => void;
      onTabPinned: (callback: (data: { id: string }) => void) => void;
      onTabUnpinned: (callback: (data: { id: string }) => void) => void;
      onTabsReordered: (callback: (data: { order: string[] }) => void) => void;
      onTabDragHover: (callback: (data: { x: number; isPinned: boolean }) => void) => void;
      onTabDragLeave: (callback: () => void) => void;
      onTabDragActive: (callback: (data: { active: boolean; isPinned: boolean }) => void) => void;
      onFullScreenChanged: (callback: (data: { isFullScreen: boolean }) => void) => void;
      onOverlayVisibilityChanged: (
        callback: (data: { type: string; visible: boolean; returnFocus?: boolean }) => void
      ) => void;
      onFocusUrlBar: (callback: () => void) => void;
      // Permission system
      respondToPermissionPrompt: (appWindowId: string, requestId: string, decision: string) => void;
      onPermissionPromptShow: (callback: (data: any) => void) => void;
      signalPermissionPromptReady: () => void;
      onPermissionPromptHide: (callback: () => void) => void;
      fetchPermissions: (searchTerm?: string) => Promise<any>;
      removePermission: (permissionId: string) => Promise<any>;
      removeAllPermissionsForOrigin: (origin: string) => Promise<any>;
      clearAllPermissions: () => Promise<any>;

      // SSL info overlay
      showSSLInfo: (
        appWindowId: string,
        data: { sslStatus: string; sslDetails: any; url: string }
      ) => void;
      hideSSLInfo: (appWindowId: string) => void;

      // Blocked pop-ups (the address field's indicator and its panel)
      showBlockedPopups: (appWindowId: string) => void;
      hideBlockedPopups: (appWindowId: string) => void;
      openBlockedPopup: (appWindowId: string, tabId: string, popupId: string) => void;
      alwaysAllowPopups: (appWindowId: string, tabId: string, site: string) => void;

      // Issue report
      showIssueReport: (appWindowId: string) => Promise<any>;
      hideIssueReport: (appWindowId: string) => Promise<any>;

      // Alert / confirm / prompt overlay
      respondToDialog: (
        appWindowId: string,
        requestId: string,
        response: { confirmed: boolean; value?: string }
      ) => void;
      hideAlertOverlay: (appWindowId: string) => void;

      // Basic auth overlay
      respondToBasicAuth: (
        appWindowId: string,
        requestId: string,
        creds: { username: string; password: string } | null
      ) => void;
      hideBasicAuthOverlay: (appWindowId: string) => void;
    };
  }
}

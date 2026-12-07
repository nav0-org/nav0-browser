import { Tab } from './tab';
import { InAppUrls } from '../../constants/app-constants';
import { initUrlAutocomplete } from './url-autocomplete';
import { UrlDisplay } from '../common/url-display';
import { TabDragController } from './tab-drag';

// The downloads button (DESIGN.md §4.1). A download's start keeps the button
// for DOWNLOAD_START_MS, the length of the arrow's dip in index.css, so one
// that ends at once still shows it started; its tick (or cross) then holds for
// DOWNLOAD_RESULT_MS.
const DOWNLOAD_START_MS = 600;
const DOWNLOAD_RESULT_MS = 2000;
const DOWNLOAD_RING_CIRCUMFERENCE = 2 * Math.PI * 14; // 87.9646

type DownloadResult = 'done' | 'failed';

export class BrowserTabManager {
  // DOM Elements
  private tabsContainer: HTMLElement;
  private tabScrollLeftButton: HTMLButtonElement;
  private tabScrollRightButton: HTMLButtonElement;
  private browserViewContainer: HTMLElement;
  private newTabButton: HTMLButtonElement;
  private backButton: HTMLButtonElement;
  private forwardButton: HTMLButtonElement;
  private refreshButton: HTMLButtonElement;
  private commandKButton: HTMLButtonElement;
  private urlInput: HTMLInputElement;
  // Inert, aria-hidden copy of the URL drawn over the input while it isn't
  // focused, with the registrable domain emphasised (see renderUrlDisplay).
  private urlDisplay: HTMLElement | null = null;
  private optionsButton: HTMLButtonElement;
  private bookmarkButton: HTMLButtonElement;
  private unbookmarkButton: HTMLButtonElement;
  private readinglistButton: HTMLButtonElement;
  private downloadsButton: HTMLButtonElement;
  private downloadProgressFill: SVGCircleElement;
  private downloadsStatus: HTMLElement;
  private readerModeButton: HTMLButtonElement;
  private pdfDownloadButton: HTMLButtonElement;
  private popupBlockedButton: HTMLButtonElement;
  private sslIndicator: HTMLButtonElement;
  private trafficLightCloseButton: HTMLButtonElement | null;
  private trafficLightZoomButton: HTMLButtonElement | null;

  // State
  private tabs: Tab[] = [];
  private activeDownloads: Map<string, { receivedBytes: number; totalBytes: number }> = new Map();
  // Downloads button: when the start animation on show ends
  private downloadStartEndsAt = 0;
  private downloadStartTimer: number | null = null;
  // A download started under another one's tick: its start plays after it
  private downloadStartDeferred = false;
  // How the last download ended, waiting for the start animation to finish
  private downloadPendingResult: DownloadResult | null = null;
  private downloadPendingTimer: number | null = null;
  // The tick or cross on show
  private downloadResult: DownloadResult | null = null;
  private downloadResultTimer: number | null = null;
  private activeTabId: string | null = null;
  // The tab we asked main to activate after the active one closed, until main
  // confirms it with TAB_ACTIVATED
  private pendingActiveTabId: string | null = null;
  private appWindowId: string | null = null;
  // The user has typed in the address field since the chrome last set it,
  // and hasn't submitted it yet.
  private urlEdited = false;
  private isPrivate = false;
  private urlAutocomplete: ReturnType<typeof initUrlAutocomplete> | null = null;
  private tabDrag: TabDragController | null = null;

  constructor() {
    this.appWindowId = window.BrowserAPI.appWindowId;
    this.isPrivate = window.BrowserAPI.isPrivate;

    if (this.isPrivate) {
      document.body.classList.add('is-private');
    }

    // Add platform class for platform-specific styling (e.g. traffic light padding on macOS)
    const platform = window.BrowserAPI.platform;
    if (platform) {
      document.body.classList.add(`platform-${platform}`);
    }
    if (window.BrowserAPI.isTitleBarRtl) {
      document.body.classList.add('titlebar-rtl');
    }

    // Track fullscreen state — on macOS the native traffic lights are hidden in
    // fullscreen, so the strip drops their 78 px column and draws its own.
    // Windows always open windowed, so the class starts off.
    window.BrowserAPI.onFullScreenChanged?.((data: { isFullScreen: boolean }) => {
      document.body.classList.toggle('is-fullscreen', data.isFullScreen);
    });

    document.addEventListener('DOMContentLoaded', () => {
      this.initializeDomElements();
      this.setupEventListeners();
      this.setupIpcListeners();
      this.setupUrlAutocomplete();

      //to handle resizing
      this.updateBrowserViewBounds();
      window.addEventListener('resize', () => this.updateBrowserViewBounds());
    });
  }

  public getTabById(tabId: string): Tab | undefined {
    return this.tabs.find((tab) => tab.id === tabId);
  }

  private initializeDomElements(): void {
    this.tabsContainer = document.getElementById('tabs-container') as HTMLElement;
    this.tabScrollLeftButton = document.getElementById('tab-scroll-left') as HTMLButtonElement;
    this.tabScrollRightButton = document.getElementById('tab-scroll-right') as HTMLButtonElement;
    this.browserViewContainer = document.getElementById('browser-view-container') as HTMLElement;
    this.newTabButton = document.getElementById('new-tab-button') as HTMLButtonElement;
    this.backButton = document.getElementById('back-button') as HTMLButtonElement;
    this.forwardButton = document.getElementById('forward-button') as HTMLButtonElement;
    this.refreshButton = document.getElementById('refresh-button') as HTMLButtonElement;
    this.commandKButton = document.getElementById('command-k-button') as HTMLButtonElement;
    this.urlInput = document.getElementById('url-input') as HTMLInputElement;
    this.urlDisplay = document.getElementById('url-display');
    this.optionsButton = document.getElementById('options-button') as HTMLButtonElement;
    this.bookmarkButton = document.getElementById('bookmark-button') as HTMLButtonElement;
    this.unbookmarkButton = document.getElementById('unbookmark-button') as HTMLButtonElement;
    this.readinglistButton = document.getElementById('readinglist-button') as HTMLButtonElement;
    this.downloadsButton = document.getElementById('downloads-button') as HTMLButtonElement;
    this.downloadProgressFill = document.querySelector(
      '.download-progress-ring-fill'
    ) as unknown as SVGCircleElement;
    this.downloadsStatus = document.getElementById('downloads-status') as HTMLElement;
    this.readerModeButton = document.getElementById('reader-mode-button') as HTMLButtonElement;
    this.pdfDownloadButton = document.getElementById('pdf-download-button') as HTMLButtonElement;
    this.popupBlockedButton = document.getElementById('popup-blocked-button') as HTMLButtonElement;
    this.sslIndicator = document.getElementById('ssl-indicator') as HTMLButtonElement;
    this.trafficLightCloseButton = document.getElementById(
      'traffic-light-close'
    ) as HTMLButtonElement | null;
    this.trafficLightZoomButton = document.getElementById(
      'traffic-light-zoom'
    ) as HTMLButtonElement | null;

    this.setupSSLIndicator();
    this.setupShortcutTooltips();
  }

  private setupShortcutTooltips(): void {
    const isMac = window.BrowserAPI.platform === 'darwin';
    const mod = isMac ? '⌘' : 'Ctrl+';
    this.backButton.title = `Go back (${isMac ? '⌘[' : 'Alt+Left'})`;
    this.forwardButton.title = `Go forward (${isMac ? '⌘]' : 'Alt+Right'})`;
    this.refreshButton.title = `Refresh (${mod}R)`;
    this.urlInput.title = `Search or enter address (${mod}L)`;
  }

  private setupEventListeners(): void {
    // New tab button
    this.newTabButton.addEventListener('click', async () => {
      window.BrowserAPI.createTab(this.appWindowId, InAppUrls.NEW_TAB, true);
    });

    // macOS traffic lights (only visible in fullscreen — see index.css). The
    // gray minimize disc stays disabled, matching the native fullscreen
    // behaviour, so only close and zoom (exit fullscreen) are wired up.
    this.trafficLightCloseButton?.addEventListener('click', () => {
      window.BrowserAPI.closeAppWindow(this.appWindowId);
    });
    this.trafficLightZoomButton?.addEventListener('click', () => {
      window.BrowserAPI.toggleFullScreenAppWindow(this.appWindowId);
    });

    // Back button
    this.backButton.addEventListener('click', () => {
      window.BrowserAPI.goBack(this.appWindowId, this.activeTabId);
    });

    // Forward button
    this.forwardButton.addEventListener('click', () => {
      window.BrowserAPI.goForward(this.appWindowId, this.activeTabId);
    });

    // Refresh button (shift+click for hard reload, click to stop while loading)
    this.refreshButton.addEventListener('click', (e: MouseEvent) => {
      const activeTab = this.getTabById(this.activeTabId);
      if (activeTab?.isLoading) {
        window.BrowserAPI.stopLoadingTab(this.appWindowId, this.activeTabId);
      } else if (e.shiftKey) {
        window.BrowserAPI.hardReloadTab(this.appWindowId, this.activeTabId);
      } else {
        window.BrowserAPI.refreshTab(this.appWindowId, this.activeTabId);
      }
    });

    this.commandKButton.addEventListener('click', () => {
      window.BrowserAPI.showCommandKOverlay(this.appWindowId);
    });

    // Click 1: Not bookmarked → add as reference bookmark
    this.bookmarkButton.addEventListener('click', async () => {
      const activeTab = this.getTabById(this.activeTabId);
      const record = await window.BrowserAPI.addBookmark(
        this.appWindowId,
        activeTab.title,
        activeTab.url,
        'reference'
      );
      activeTab.isBookmark = true;
      activeTab.bookmarkId = record.id;
      activeTab.bookmarkType = 'reference';
      this.handleBookmark();
    });
    // Click 2: Reference bookmark → change to reading list (queue)
    this.unbookmarkButton.addEventListener('click', async () => {
      const activeTab = this.getTabById(this.activeTabId);
      await window.BrowserAPI.updateBookmarkType(this.appWindowId, activeTab.bookmarkId, 'queue');
      activeTab.bookmarkType = 'queue';
      this.handleBookmark();
    });
    // Click 3: Reading list → remove entirely
    this.readinglistButton.addEventListener('click', async () => {
      const activeTab = this.getTabById(this.activeTabId);
      await window.BrowserAPI.removeBookmark(this.appWindowId, activeTab.bookmarkId);
      activeTab.isBookmark = false;
      activeTab.bookmarkId = null;
      activeTab.bookmarkType = null;
      this.handleBookmark();
    });

    // Reader mode button
    this.readerModeButton.addEventListener('click', () => {
      window.BrowserAPI.toggleReaderMode(this.appWindowId, this.activeTabId);
    });

    // PDF download button
    this.pdfDownloadButton.addEventListener('click', () => {
      window.BrowserAPI.downloadCurrentPdf(this.appWindowId, this.activeTabId);
    });

    // Blocked pop-up indicator: opens (or closes) the panel listing them
    this.popupBlockedButton.addEventListener('click', () => {
      window.BrowserAPI.showBlockedPopups(this.appWindowId);
    });

    // URL input - navigate on Enter key. If a suggestion is highlighted in the
    // autocomplete dropdown, defer to it; otherwise treat the input value as the target.
    this.urlInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (this.urlAutocomplete?.hasOpenSuggestion()) {
        this.urlAutocomplete.consumeActiveSuggestion();
        return;
      }
      this.urlAutocomplete?.close();
      this.navigateToURL();
    });

    // Keep the at-rest display in step with whatever the field holds, typed or set.
    this.urlInput.addEventListener('input', () => {
      this.urlEdited = true;
      this.renderUrlDisplay();
      this.updateSSLIndicator();
    });
    this.urlInput.addEventListener('blur', () => this.renderUrlDisplay());

    this.downloadsButton.addEventListener('click', () => {
      window.BrowserAPI.createTab(this.appWindowId, InAppUrls.DOWNLOADS, true);
    });

    this.optionsButton.addEventListener('click', async () => {
      await window.BrowserAPI.showOptionsMenu(this.appWindowId);
    });

    // Tab scroll buttons
    this.tabScrollLeftButton.addEventListener('click', () => {
      this.tabsContainer.scrollBy({ left: -200, behavior: 'smooth' });
    });

    this.tabScrollRightButton.addEventListener('click', () => {
      this.tabsContainer.scrollBy({ left: 200, behavior: 'smooth' });
    });

    // Update scroll arrow visibility on scroll and resize. The resize callback
    // is deferred to the next frame so toggling the arrows' visibility (which
    // can itself change layout) doesn't re-enter the observer synchronously and
    // trip the benign "ResizeObserver loop" warning.
    this.tabsContainer.addEventListener('scroll', () => this.updateTabScrollButtons());
    new ResizeObserver(() => {
      window.requestAnimationFrame(() => this.updateTabScrollButtons());
    }).observe(this.tabsContainer);

    // Dragging tabs: along the strip to reorder, out of it to another window.
    this.tabDrag = new TabDragController({
      appWindowId: this.appWindowId,
      canDetach: !this.isPrivate,
      strip: document.querySelector('.tab-bar') as HTMLElement,
      container: this.tabsContainer,
      scrollLeftButton: this.tabScrollLeftButton,
      getTabs: () => this.tabs,
      commitOrder: (order) => this.commitTabOrder(order),
    });
  }

  private setupIpcListeners(): void {
    window.BrowserAPI.onNewTabCreated(
      (tab: {
        id: string;
        url: string;
        title: string;
        index?: number;
        faviconUrl?: string | null;
      }) => {
        if (this.getTabById(tab.id)) return;
        // A drag under way would put it out of place.
        this.tabDrag?.cancel();

        const newTab = new Tab(tab.id, tab.url, tab.title);
        newTab.createTabElement(this.appWindowId);
        if (newTab.getTabElement()) this.tabDrag?.prepareTab(newTab.getTabElement());
        // A restored tab that hasn't loaded comes with its icon.
        if (tab.faviconUrl) newTab.updateTabFavicon(tab.faviconUrl);
        const newElement = newTab.getTabElement();

        // Tabs spawned from a page arrive with the index they should occupy
        // (right after their opener); everything else appends at the end.
        const insertAt =
          typeof tab.index === 'number' && tab.index >= 0 && tab.index < this.tabs.length
            ? tab.index
            : this.tabs.length;
        const referenceTab = this.tabs[insertAt];
        this.tabs.splice(insertAt, 0, newTab);

        const referenceElement = referenceTab?.getTabElement();
        if (newElement && referenceElement) {
          this.tabsContainer.insertBefore(newElement, referenceElement);
        } else if (newElement) {
          this.tabsContainer.appendChild(newElement);
        }

        this.updateTabScrollButtons();
      }
    );

    // Tab activated
    window.BrowserAPI.onTabActivated((data: { id: string; url: string }) => {
      const newActiveTab = this.getTabById(data.id);
      this.activeTabId = data.id;
      this.pendingActiveTabId = null;
      this.updateActiveTab();
      this.setUrlInputValue(newActiveTab.url);
      this.backButton.disabled = !newActiveTab.canGoBack;
      this.forwardButton.disabled = !newActiveTab.canGoForward;
      this.handleBookmark();
      this.updateReaderModeButton();
      this.updatePopupBlockedButton();
      this.updateSSLIndicator();
      this.updateRefreshButton();
    });

    // Tab closed
    window.BrowserAPI.onTabClosed((data: { id: string; nextActivatedByMain?: boolean }) => {
      let newActiveTabId;
      // The tab we handed over to can close before main activates it (two tabs
      // closing at once, Close Other Tabs): hand over again from there. A tab
      // that moved to another window leaves main to pick the next one (asking
      // for it here would focus this window: see AppWindow.detachTab()).
      if (
        !data.nextActivatedByMain &&
        (data.id === this.activeTabId || data.id === this.pendingActiveTabId)
      ) {
        const oldTabIndex = this.tabs.findIndex((tab) => tab.id === data.id);
        if (oldTabIndex === 0 && this.tabs.length > 1) {
          newActiveTabId = this.tabs[1].id;
        } else if (oldTabIndex > 0) {
          newActiveTabId = this.tabs[oldTabIndex - 1].id;
        }
      }

      this.removeTab(data.id);
      if (newActiveTabId) {
        this.pendingActiveTabId = newActiveTabId;
        window.BrowserAPI.activateTab(this.appWindowId, newActiveTabId, true);
      } else if (this.tabs.length === 0) {
        window.BrowserAPI.closeAppWindow(this.appWindowId);
      }
    });

    // Tab title updated
    window.BrowserAPI.onTabTitleUpdated((data: { id: string; title: string }) => {
      this.getTabById(data.id)?.updateTabTitle(data.title);
    });

    // Tab URL updated
    window.BrowserAPI.onTabUrlUpdated(
      (data: {
        id: string;
        url: string;
        isBookmark: boolean;
        bookmarkId: string | null;
        bookmarkType: 'reference' | 'queue' | null;
        canGoBack: boolean;
        canGoForward: boolean;
        sslStatus?: string;
        sslDetails?: {
          issuer: string;
          validFrom: string;
          validTo: string;
          subjectName: string;
        } | null;
      }) => {
        const tab = this.getTabById(data.id);
        if (tab) {
          tab.handleUrlChange(
            data.url,
            data.isBookmark,
            data.bookmarkId,
            data.bookmarkType,
            data.canGoBack,
            data.canGoForward
          );
          tab.sslStatus = (data.sslStatus as 'secure' | 'insecure' | 'internal') || 'internal';
          tab.sslDetails = data.sslDetails || null;
        }
        if (data.id === this.activeTabId) {
          this.setUrlInputValue(data.url);
          this.backButton.disabled = !data.canGoBack;
          this.forwardButton.disabled = !data.canGoForward;
          this.handleBookmark();
          this.updateSSLIndicator();
          this.updatePdfDownloadButton();
        }
      }
    );

    // Back and Forward changed without a navigation of the page's own (an
    // iframe's, or the user's first input on the page): the field stays as is.
    window.BrowserAPI.onTabBackForwardUpdated((data) => {
      const tab = this.getTabById(data.id);
      if (!tab) return;
      tab.canGoBack = data.canGoBack;
      tab.canGoForward = data.canGoForward;
      if (data.id === this.activeTabId) {
        this.backButton.disabled = !data.canGoBack;
        this.forwardButton.disabled = !data.canGoForward;
      }
    });

    window.BrowserAPI.onTabMutedChanged((data: { id: string; isMuted: boolean }) => {
      this.getTabById(data.id)?.setMuted(data.isMuted);
    });

    // A tab's page had a pop-up blocked, or its list emptied (it navigated,
    // or the last one was opened from the panel)
    window.BrowserAPI.onTabBlockedPopupsChanged((data: { id: string; count: number }) => {
      const tab = this.getTabById(data.id);
      if (!tab) return;
      tab.blockedPopupCount = data.count;
      if (data.id === this.activeTabId) this.updatePopupBlockedButton();
    });

    window.BrowserAPI.onTabFaviconUpdated((data: { id: string; faviconUrl: string | null }) => {
      const tab = this.getTabById(data.id);
      if (data.faviconUrl) tab?.updateTabFavicon(data.faviconUrl);
      else tab?.clearFavicon();
    });

    // A failed load commits no URL update, so the failure stands in for one:
    // the field keeps the URL that failed, with that URL's bookmark state. No
    // connection was made, so there's no security state and the field leads
    // with the search icon, not a lock.
    window.BrowserAPI.onNavigationFailed((data) => {
      const tab = this.getTabById(data.id);
      if (!tab) return;
      // A failure can arrive long after the load started (a timeout), while
      // the user is already typing something else: leave their text alone.
      // Not text they submitted, or left when focus went elsewhere (the field
      // stays the document's active element when focus moves to the page or
      // another app).
      const isTyping =
        data.id === this.activeTabId &&
        this.urlEdited &&
        document.hasFocus() &&
        document.activeElement === this.urlInput;
      tab.handleUrlChange(
        data.url,
        data.isBookmark,
        data.bookmarkId,
        data.bookmarkType,
        data.canGoBack,
        data.canGoForward
      );
      tab.loadFailed = true;
      tab.sslStatus = 'internal';
      tab.sslDetails = null;
      tab.clearFavicon();
      if (data.id === this.activeTabId) {
        if (isTyping) {
          this.updateSSLIndicator();
        } else {
          this.setUrlInputValue(data.url);
        }
        this.backButton.disabled = !data.canGoBack;
        this.forwardButton.disabled = !data.canGoForward;
        this.handleBookmark();
        this.updatePdfDownloadButton();
      }
    });

    // The ⋮ button and the security indicator stay pressed while the popover
    // they opened is showing. Closed with Esc, it hands focus back to them.
    window.BrowserAPI.onOverlayVisibilityChanged(
      (data: { type: string; visible: boolean; returnFocus?: boolean }) => {
        const opener =
          data.type === 'options-menu'
            ? this.optionsButton
            : data.type === 'ssl-info'
              ? this.sslIndicator
              : data.type === 'blocked-popups'
                ? this.popupBlockedButton
                : null;
        opener?.setAttribute('aria-expanded', String(data.visible));
        if (data.returnFocus) opener?.focus();
      }
    );

    // Tab loading state changed
    window.BrowserAPI.onTabLoadingChanged((data: { id: string; isLoading: boolean }) => {
      this.getTabById(data.id)?.setLoading(data.isLoading);
      if (data.id === this.activeTabId) {
        this.updateRefreshButton();
      }
    });

    // Download progress tracking
    window.BrowserAPI.onDownloadStarted(
      (data: { downloadId: string; fileName: string; totalBytes: number }) => {
        // The first of a batch starts from an empty ring, even if the last
        // download's closed ring is still on show.
        if (this.activeDownloads.size === 0) this.resetDownloadRing();
        this.activeDownloads.set(data.downloadId, {
          receivedBytes: 0,
          totalBytes: data.totalBytes,
        });
        // A tick on show keeps its two seconds; this start follows it.
        if (this.downloadResult) this.downloadStartDeferred = true;
        else this.playDownloadStart();
        this.downloadsStatus.textContent = `Download started: ${data.fileName}`;
        this.updateDownloadProgress();
      }
    );

    window.BrowserAPI.onDownloadProgress(
      (data: { downloadId: string; receivedBytes: number; totalBytes: number }) => {
        const download = this.activeDownloads.get(data.downloadId);
        if (download) {
          download.receivedBytes = data.receivedBytes;
          download.totalBytes = data.totalBytes;
        }
        this.updateDownloadProgress();
      }
    );

    window.BrowserAPI.onDownloadCompleted(
      (data: { downloadId: string; state: string; fileName: string }) => {
        this.activeDownloads.delete(data.downloadId);
        // Cancelled is the user's own doing (or the app quitting): the ring
        // goes and there is nothing to report.
        if (data.state === 'cancelled') {
          this.updateDownloadProgress();
          return;
        }
        const result: DownloadResult = data.state === 'completed' ? 'done' : 'failed';
        this.downloadsStatus.textContent =
          result === 'done'
            ? `Download complete: ${data.fileName}`
            : `Download failed: ${data.fileName}`;
        this.queueDownloadResult(result);
      }
    );

    // Reader mode availability changed
    window.BrowserAPI.onReaderModeAvailabilityChanged(
      (data: { id: string; isEligible: boolean }) => {
        const tab = this.getTabById(data.id);
        if (tab) {
          tab.isReaderModeEligible = data.isEligible;
          if (data.id === this.activeTabId) {
            this.updateReaderModeButton();
          }
        }
      }
    );

    // Tab pinned
    window.BrowserAPI.onTabPinned((data: { id: string }) => {
      const tab = this.getTabById(data.id);
      if (tab) {
        tab.pinTab();
        this.reorderPinnedTabs();
      }
    });

    // Tab unpinned
    window.BrowserAPI.onTabUnpinned((data: { id: string }) => {
      const tab = this.getTabById(data.id);
      if (tab) {
        tab.unpinTab();
        this.reorderPinnedTabs();
      }
    });

    // Tabs reordered (e.g. dragged in the Command-O tab switcher)
    window.BrowserAPI.onTabsReordered((data: { order: string[] }) => {
      this.applyTabOrder(data.order);
    });

    // Another window's tab dragged over this strip, and away
    window.BrowserAPI.onTabDragHover((data: { x: number; isPinned: boolean }) => {
      this.tabDrag?.showDropTarget(data.x, data.isPinned);
    });
    window.BrowserAPI.onTabDragLeave(() => {
      this.tabDrag?.clearDropTarget();
    });
    // A tab dragged with the system's drag session (macOS), from any window
    window.BrowserAPI.onTabDragActive((data: { active: boolean; isPinned: boolean }) => {
      this.tabDrag?.setIncomingDrag(data.active, data.isPinned);
    });

    // Reader mode state changed
    window.BrowserAPI.onReaderModeStateChanged((data: { id: string; isActive: boolean }) => {
      const tab = this.getTabById(data.id);
      if (tab) {
        tab.isReaderModeActive = data.isActive;
        if (data.id === this.activeTabId) {
          this.updateReaderModeButton();
        }
      }
    });

    // Focus address bar (CmdOrCtrl+L)
    window.BrowserAPI.onFocusUrlBar?.(() => {
      this.urlInput.focus();
      this.urlInput.select();
    });
  }

  // The trailing field buttons show and hide with the hidden attribute, not
  // style.display, so a shown button keeps the stylesheet's flex centring.
  private handleBookmark(): void {
    const activeTab = this.getTabById(this.activeTabId);
    if (activeTab) {
      // Internal pages (Nav0://new-tab, history, bookmarks, etc.) and blank
      // tabs (empty URL) can't be bookmarked, so hide all three states.
      const url = (activeTab.url || '').trim();
      const isInternal = !url || url.toLowerCase().startsWith(InAppUrls.PREFIX.toLowerCase());
      if (isInternal) {
        this.bookmarkButton.hidden = true;
        this.unbookmarkButton.hidden = true;
        this.readinglistButton.hidden = true;
      } else if (activeTab.isBookmark && activeTab.bookmarkType === 'queue') {
        // State 3: Reading list — show reading list button
        this.bookmarkButton.hidden = true;
        this.unbookmarkButton.hidden = true;
        this.readinglistButton.hidden = false;
      } else if (activeTab.isBookmark) {
        // State 2: Bookmarked (reference) — show unbookmark button
        this.bookmarkButton.hidden = true;
        this.unbookmarkButton.hidden = false;
        this.readinglistButton.hidden = true;
      } else {
        // State 1: Not bookmarked — show bookmark button
        this.bookmarkButton.hidden = false;
        this.unbookmarkButton.hidden = true;
        this.readinglistButton.hidden = true;
      }
    }
  }

  private updateReaderModeButton(): void {
    const activeTab = this.getTabById(this.activeTabId);
    if (!activeTab || !activeTab.isReaderModeEligible) {
      this.readerModeButton.hidden = true;
      return;
    }
    this.readerModeButton.hidden = false;
    if (activeTab.isReaderModeActive) {
      this.readerModeButton.classList.add('active');
      this.readerModeButton.title = 'Exit reader mode';
    } else {
      this.readerModeButton.classList.remove('active');
      this.readerModeButton.title = 'Reader mode';
    }
  }

  // Only for the active tab, and only while its page has had pop-ups blocked.
  private updatePopupBlockedButton(): void {
    const count = this.getTabById(this.activeTabId)?.blockedPopupCount ?? 0;
    this.popupBlockedButton.hidden = count === 0;
    const label = count > 1 ? `${count} pop-ups blocked` : 'Pop-up blocked';
    this.popupBlockedButton.title = label;
    this.popupBlockedButton.setAttribute('aria-label', label);
  }

  private updatePdfDownloadButton(): void {
    const activeTab = this.getTabById(this.activeTabId);
    // An error page has no PDF to download, whatever its URL says.
    if (!activeTab || !activeTab.url || activeTab.loadFailed) {
      this.pdfDownloadButton.hidden = true;
      return;
    }
    // Detect PDF by URL extension or Chrome's built-in PDF viewer URL
    const url = activeTab.url.toLowerCase();
    const isPdf =
      url.endsWith('.pdf') ||
      url.includes('.pdf?') ||
      url.includes('.pdf#') ||
      url.includes('content-type=application/pdf');
    this.pdfDownloadButton.hidden = !isPdf;
  }

  private removeTab(tabId: string): void {
    if (this.tabDrag?.isDragging(tabId)) this.tabDrag.cancel();
    const tabToBeClosed = this.getTabById(tabId);
    this.tabs = this.tabs.filter((tab) => tab.id !== tabId);

    if (tabToBeClosed?.getTabElement()) {
      this.tabsContainer.removeChild(tabToBeClosed.getTabElement());
    }

    this.updateTabScrollButtons();

    // if (tabId === this.activeTabId) {
    //   this.activeTabId = this.tabs.length > 0 ? this.tabs[0].id : null;
    //   this.updateActiveTab();
    // }
  }

  private updateActiveTab(): void {
    this.tabs.forEach((tab) => {
      if (tab.id === this.activeTabId) {
        tab.activateTab();
      } else {
        tab.deactivateTab();
      }
    });

    if (this.activeTabId) {
      const activeTab = this.getTabById(this.activeTabId);
      if (activeTab) {
        this.setUrlInputValue(activeTab.url);
        this.handleBookmark();
        this.backButton.disabled = !activeTab.canGoBack;
        this.forwardButton.disabled = !activeTab.canGoForward;
        this.updatePdfDownloadButton();
      }
    }

    this.scrollActiveTabIntoView();
  }

  private navigateToURL(url?: string): void {
    const target = (url ?? this.urlInput.value).trim();
    this.urlEdited = false;
    if (target) {
      window.BrowserAPI.navigate(this.appWindowId, this.activeTabId, target);
    }
  }

  private setupUrlAutocomplete(): void {
    this.urlAutocomplete = initUrlAutocomplete({
      appWindowId: this.appWindowId,
      urlInput: this.urlInput,
      getActiveTabId: () => this.activeTabId,
      onSelectionEnter: (url: string) => {
        this.setUrlInputValue(url);
        this.navigateToURL(url);
      },
    });
  }

  // Every programmatic write to the address field goes through here, so the
  // display drawn over it can never diverge from the value.
  private setUrlInputValue(value: string): void {
    this.urlInput.value = value;
    this.urlEdited = false;
    this.renderUrlDisplay();
    this.updateSSLIndicator();
  }

  // Draws the field's value for display only, with the registrable domain
  // emphasised (DESIGN.md §4.1); the input keeps the raw URL and shows it while
  // focused. Text nodes only — never innerHTML with URL text.
  private renderUrlDisplay(): void {
    if (!this.urlDisplay) return;
    const value = this.urlInput.value;
    const parts = UrlDisplay.split(value);
    if (!parts) {
      this.urlDisplay.replaceChildren(UrlDisplay.format(value));
      return;
    }
    const activeTab = this.getTabById(this.activeTabId);
    // A certificate error (on the warning, or after bypassing it): an https
    // URL whose connection is marked not secure.
    const isCertificateError =
      parts.scheme.toLowerCase() === 'https' &&
      activeTab?.sslStatus === 'insecure' &&
      activeTab.url === value;
    this.urlDisplay.replaceChildren(
      ...[
        this.urlDisplaySegment(
          parts.scheme,
          isCertificateError ? 'url-display-scheme-insecure' : 'url-display-muted'
        ),
        this.urlDisplaySegment(parts.beforeDomain, 'url-display-muted'),
        this.urlDisplaySegment(parts.domain, 'url-display-domain'),
        this.urlDisplaySegment(parts.afterDomain, 'url-display-muted'),
      ].filter((segment): segment is HTMLSpanElement => segment !== null)
    );
  }

  private urlDisplaySegment(text: string, className: string): HTMLSpanElement | null {
    if (!text) return null;
    const segment = document.createElement('span');
    segment.className = className;
    segment.textContent = text;
    return segment;
  }

  private updateDownloadProgress(): void {
    const downloading = this.activeDownloads.size > 0;
    // The ring also stays for a result, on show or waiting its turn.
    const result = this.downloadResult ?? this.downloadPendingResult;
    this.downloadsButton.classList.toggle('is-downloading', downloading);
    this.downloadsButton.classList.toggle('has-ring', downloading || result !== null);

    if (downloading) {
      let totalReceived = 0;
      let totalSize = 0;
      this.activeDownloads.forEach((dl) => {
        totalReceived += dl.receivedBytes;
        totalSize += dl.totalBytes;
      });
      this.setDownloadRing(totalSize > 0 ? totalReceived / totalSize : 0.5);
    } else if (result === 'done') {
      // Nothing left to download: the ring closes. After a failure, or as it
      // fades out, it stays where it stopped.
      this.setDownloadRing(1);
    }
  }

  private setDownloadRing(progress: number): void {
    const offset = DOWNLOAD_RING_CIRCUMFERENCE * (1 - progress);
    this.downloadProgressFill.style.strokeDashoffset = offset.toString();
  }

  /** Empty the ring at once, without its sweep. */
  private resetDownloadRing(): void {
    this.downloadsButton.classList.add('ring-reset');
    this.setDownloadRing(0);
    // Apply the jump before the sweep comes back.
    void this.downloadsButton.offsetWidth;
    this.downloadsButton.classList.remove('ring-reset');
  }

  /** The arrow dips into the tray. One already dipping carries on. */
  private playDownloadStart(): void {
    const now = performance.now();
    if (now < this.downloadStartEndsAt) return;
    this.downloadStartEndsAt = now + DOWNLOAD_START_MS;

    // Off, a reflow, then on: the animation runs again from its start.
    this.downloadsButton.classList.remove('is-starting');
    void this.downloadsButton.offsetWidth;
    this.downloadsButton.classList.add('is-starting');
    if (this.downloadStartTimer !== null) window.clearTimeout(this.downloadStartTimer);
    this.downloadStartTimer = window.setTimeout(() => {
      this.downloadStartTimer = null;
      this.downloadsButton.classList.remove('is-starting');
    }, DOWNLOAD_START_MS);
  }

  /**
   * A download finished or failed. Its mark shows once the start animation is
   * through; if a mark is already on show, that one is held again instead.
   */
  private queueDownloadResult(result: DownloadResult): void {
    const wait = this.downloadStartEndsAt - performance.now();
    if (this.downloadResult || wait <= 0) {
      this.showDownloadResult(result);
      return;
    }
    this.downloadPendingResult = result;
    if (this.downloadPendingTimer === null) {
      this.downloadPendingTimer = window.setTimeout(() => {
        this.downloadPendingTimer = null;
        if (this.downloadPendingResult) this.showDownloadResult(this.downloadPendingResult);
      }, wait);
    }
    this.updateDownloadProgress();
  }

  private showDownloadResult(result: DownloadResult): void {
    this.downloadPendingResult = null;
    this.downloadResult = result;
    this.downloadsButton.classList.toggle('is-done', result === 'done');
    this.downloadsButton.classList.toggle('is-failed', result === 'failed');
    if (this.downloadResultTimer !== null) window.clearTimeout(this.downloadResultTimer);
    this.downloadResultTimer = window.setTimeout(
      () => this.clearDownloadResult(),
      DOWNLOAD_RESULT_MS
    );
    this.updateDownloadProgress();
  }

  private clearDownloadResult(): void {
    this.downloadResultTimer = null;
    this.downloadResult = null;
    this.downloadsButton.classList.remove('is-done', 'is-failed');
    this.updateDownloadProgress();

    // A download that started under the mark, and is still going, now shows
    // that it started.
    const startDeferred = this.downloadStartDeferred;
    this.downloadStartDeferred = false;
    if (startDeferred && this.activeDownloads.size > 0) this.playDownloadStart();
  }

  private updateTabScrollButtons(): void {
    const { scrollLeft, scrollWidth, clientWidth } = this.tabsContainer;
    const canScrollLeft = scrollLeft > 0;
    const canScrollRight = scrollLeft + clientWidth < scrollWidth - 1;

    this.tabScrollLeftButton.classList.toggle('visible', canScrollLeft);
    this.tabScrollRightButton.classList.toggle('visible', canScrollRight);
  }

  private reorderPinnedTabs(): void {
    this.tabDrag?.cancel();
    const pinnedTabs = this.tabs.filter((t) => t.isPinned);
    const unpinnedTabs = this.tabs.filter((t) => !t.isPinned);
    this.tabs = [...pinnedTabs, ...unpinnedTabs];

    // Reorder DOM elements
    for (const tab of this.tabs) {
      const el = tab.getTabElement();
      if (el) {
        this.tabsContainer.appendChild(el);
      }
    }
  }

  // Reorders the visible tab strip to match an authoritative order from the
  // main process. Unknown ids are skipped; any local tabs missing from the
  // order are kept in their current relative position at the end.
  private applyTabOrder(order: string[]): void {
    // An order matching the strip's (main confirming a drop in it) changes
    // nothing, and leaves a settling tab to settle.
    const current = this.tabs.map((t) => t.id);
    if (order.length === current.length && order.every((id, i) => id === current[i])) return;
    this.tabDrag?.cancel();
    const byId = new Map(this.tabs.map((t) => [t.id, t]));
    const reordered: Tab[] = [];
    for (const id of order) {
      const tab = byId.get(id);
      if (tab) {
        reordered.push(tab);
        byId.delete(id);
      }
    }
    // Append any tabs that weren't part of the order, preserving their order.
    for (const tab of this.tabs) {
      if (byId.has(tab.id)) {
        reordered.push(tab);
      }
    }
    this.tabs = reordered;

    // Reorder DOM elements to match.
    for (const tab of this.tabs) {
      const el = tab.getTabElement();
      if (el) {
        this.tabsContainer.appendChild(el);
      }
    }
  }

  // A tab dropped in a new place in the strip: its DOM is in that order
  // already (TabDragController); the list and main follow.
  private commitTabOrder(order: string[]): void {
    const byId = new Map(this.tabs.map((t) => [t.id, t]));
    const reordered = order.map((id) => byId.get(id)).filter((t): t is Tab => !!t);
    this.tabs = [...reordered, ...this.tabs.filter((t) => !reordered.includes(t))];
    window.BrowserAPI.reorderTabs(this.appWindowId, order);
  }

  private scrollActiveTabIntoView(): void {
    if (!this.activeTabId) return;
    const activeTab = this.getTabById(this.activeTabId);
    const el = activeTab?.getTabElement();
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }

  // Inline SVG strings for the refresh/stop toggle on the nav bar
  private static readonly REFRESH_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>';
  private static readonly STOP_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

  private updateRefreshButton(): void {
    const activeTab = this.getTabById(this.activeTabId);
    const isLoading = !!activeTab?.isLoading;
    if (isLoading) {
      this.refreshButton.innerHTML = BrowserTabManager.STOP_ICON;
      this.refreshButton.title = 'Stop loading';
    } else {
      this.refreshButton.innerHTML = BrowserTabManager.REFRESH_ICON;
      this.refreshButton.title = 'Refresh';
    }
  }

  // Inline SVG strings for SSL indicator icons (avoids Lucide element replacement issues)
  private static readonly SSL_ICON_SEARCH =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>';
  private static readonly SSL_ICON_SECURE =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  private static readonly SSL_ICON_INSECURE =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

  private setupSSLIndicator(): void {
    this.sslIndicator.addEventListener('click', () => {
      const activeTab = this.getTabById(this.activeTabId);
      if (!activeTab) return;
      if (this.showsSearchIndicator(activeTab)) return;
      window.BrowserAPI.showSSLInfo(this.appWindowId, {
        sslStatus: activeTab.sslStatus,
        sslDetails: activeTab.sslDetails,
        url: activeTab.url,
      });
    });
  }

  // The URL is being edited while the field no longer holds the tab's URL.
  private isEditingUrl(tab: Tab): boolean {
    return this.urlInput.value !== tab.url;
  }

  // The field leads with the display-only search icon on built-in pages, after
  // a failed load, and while the URL is being edited — DESIGN.md §4.1.
  private showsSearchIndicator(tab: Tab): boolean {
    const url = tab.url;
    const isNewTab = !url || url === '' || url.startsWith('Nav0://');
    return isNewTab || tab.loadFailed || this.isEditingUrl(tab);
  }

  private updateSSLIndicator(): void {
    const activeTab = this.getTabById(this.activeTabId);
    if (!activeTab) return;

    const sslStatus = activeTab.sslStatus || 'internal';

    // Editing also hides the trailing buttons, which act on the loaded page
    // rather than on what's typed (index.css).
    this.urlInput
      .closest('.address-bar')
      ?.classList.toggle('is-editing', this.isEditingUrl(activeTab));

    // Remove all state classes
    this.sslIndicator.classList.remove('ssl-search', 'ssl-secure', 'ssl-insecure');

    // The search icon is display-only: it leaves the tab order and the
    // accessibility tree rather than reading as a button that does nothing.
    const isSearch = this.showsSearchIndicator(activeTab);
    if (isSearch) {
      this.sslIndicator.tabIndex = -1;
      this.sslIndicator.setAttribute('aria-hidden', 'true');
    } else {
      this.sslIndicator.removeAttribute('tabindex');
      this.sslIndicator.removeAttribute('aria-hidden');
    }

    if (isSearch) {
      this.sslIndicator.innerHTML = BrowserTabManager.SSL_ICON_SEARCH;
      this.sslIndicator.classList.add('ssl-search');
      this.sslIndicator.title = 'Search';
    } else if (sslStatus === 'secure') {
      this.sslIndicator.innerHTML = BrowserTabManager.SSL_ICON_SECURE;
      this.sslIndicator.classList.add('ssl-secure');
      this.sslIndicator.title = 'Connection is secure';
    } else if (sslStatus === 'insecure') {
      this.sslIndicator.innerHTML = BrowserTabManager.SSL_ICON_INSECURE;
      this.sslIndicator.classList.add('ssl-insecure');
      this.sslIndicator.title = 'Connection is not secure';
    } else {
      // Internal pages - show lock (these are local safe pages)
      this.sslIndicator.innerHTML = BrowserTabManager.SSL_ICON_SECURE;
      this.sslIndicator.classList.add('ssl-search');
      this.sslIndicator.title = 'Internal page';
    }
  }

  private updateBrowserViewBounds(): void {
    const rect = this.browserViewContainer.getBoundingClientRect();
    window.BrowserAPI.updateBrowserViewBounds(this.appWindowId, {
      x: 0,
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    });
  }
}

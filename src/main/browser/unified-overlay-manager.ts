import { WebContentsView } from 'electron';
import { OverlayHandler } from './overlay-handlers/overlay-handler';
import { CommandKHandler } from './overlay-handlers/command-k-handler';
import { CommandOHandler } from './overlay-handlers/command-o-handler';
import { OptionsMenuHandler } from './overlay-handlers/options-menu-handler';
import { IssueReportHandler } from './overlay-handlers/issue-report-handler';
import { SSLInfoHandler } from './overlay-handlers/ssl-info-handler';
import { AlertHandler } from './overlay-handlers/alert-handler';
import { BasicAuthHandler } from './overlay-handlers/basic-auth-handler';
import { BlockedPopupsHandler } from './overlay-handlers/blocked-popups-handler';
import { BlockedPopupsPanelData } from '../../types/blocked-popup-types';
import {
  UrlAutocompleteHandler,
  UrlAutocompleteSuggestion,
} from './overlay-handlers/url-autocomplete-handler';

export type OverlayType =
  | 'command-k'
  | 'command-o'
  | 'options-menu'
  | 'issue-report'
  | 'ssl-info'
  | 'alert'
  | 'basic-auth'
  | 'url-autocomplete'
  | 'blocked-popups';

export class UnifiedOverlayManager {
  private webContentsViewInstance: WebContentsView;
  private visibleOverlays: Set<OverlayType> = new Set();
  private handlers: Map<OverlayType, OverlayHandler> = new Map();
  private readyPromise: Promise<void>;
  private sslInfoHandler: SSLInfoHandler;
  private urlAutocompleteHandler: UrlAutocompleteHandler;
  private blockedPopupsHandler: BlockedPopupsHandler;
  private onVisibilityChange: ((type: OverlayType, visible: boolean) => void) | null = null;

  constructor(appWindowId: string, isPrivate: boolean, partitionSetting: string) {
    this.webContentsViewInstance = new WebContentsView({
      webPreferences: {
        preload: OVERLAY_PRELOAD_WEBPACK_ENTRY,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        partition: partitionSetting,
        additionalArguments: [`--app-window-id=${appWindowId}`, `--is-private=${isPrivate}`],
        transparent: true,
      },
    });

    // Set up handlers
    this.handlers.set('command-k', new CommandKHandler());
    this.handlers.set('command-o', new CommandOHandler());
    this.handlers.set('options-menu', new OptionsMenuHandler());
    this.handlers.set('issue-report', new IssueReportHandler());

    this.sslInfoHandler = new SSLInfoHandler();
    this.handlers.set('ssl-info', this.sslInfoHandler);
    this.handlers.set('alert', new AlertHandler());
    this.handlers.set('basic-auth', new BasicAuthHandler());

    this.urlAutocompleteHandler = new UrlAutocompleteHandler();
    this.handlers.set('url-autocomplete', this.urlAutocompleteHandler);

    this.blockedPopupsHandler = new BlockedPopupsHandler();
    this.handlers.set('blocked-popups', this.blockedPopupsHandler);

    // Set up SSL info listeners
    this.sslInfoHandler.setupListeners(this.webContentsViewInstance.webContents);
    this.blockedPopupsHandler.setupListeners(this.webContentsViewInstance.webContents);

    this.readyPromise = new Promise<void>((resolve) => {
      this.webContentsViewInstance.webContents.once('did-finish-load', () => resolve());
    });

    this.webContentsViewInstance.webContents.loadURL(OVERLAY_WEBPACK_ENTRY);

    this.webContentsViewInstance.webContents.setWindowOpenHandler(() => {
      return { action: 'deny' as const };
    });

    // this.webContentsViewInstance.webContents.openDevTools({ mode: 'detach' });
  }

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  getWebContentsViewInstance(): WebContentsView {
    return this.webContentsViewInstance;
  }

  // A WebContentsView's page isn't closed with its window, so the window calls
  // this once it has closed. Listeners go first, as for a closing tab: nothing
  // here should run for a page that is going away.
  destroy(): void {
    const webContents = this.webContentsViewInstance.webContents;
    if (!webContents || webContents.isDestroyed()) return;
    webContents.removeAllListeners();
    webContents.close();
  }

  // Called on every show and hide, so the window chrome can mirror an
  // overlay's state (e.g. keep the button that opened it pressed).
  setOnVisibilityChange(callback: (type: OverlayType, visible: boolean) => void): void {
    this.onVisibilityChange = callback;
  }

  showOverlay(type: OverlayType, data?: any): void {
    this.visibleOverlays.add(type);
    const handler = this.handlers.get(type);
    if (handler) {
      handler.onShow(this.webContentsViewInstance.webContents, data);
    }
    this.onVisibilityChange?.(type, true);
  }

  hideOverlay(type: OverlayType): void {
    if (!this.visibleOverlays.has(type)) return;
    this.visibleOverlays.delete(type);
    const handler = this.handlers.get(type);
    if (handler) {
      handler.onHide(this.webContentsViewInstance.webContents);
    }
    this.onVisibilityChange?.(type, false);
  }

  isVisible(type: OverlayType): boolean {
    return this.visibleOverlays.has(type);
  }

  hasAnyVisible(): boolean {
    return this.visibleOverlays.size > 0;
  }

  // SSL info specific
  setSSLInfoOnDismiss(callback: () => void): void {
    this.sslInfoHandler.setOnDismiss(callback);
  }

  async getSSLContentHeight(): Promise<number> {
    return this.sslInfoHandler.getContentHeight(this.webContentsViewInstance.webContents);
  }

  // Blocked pop-ups specific
  setBlockedPopupsOnDismiss(callback: (returnFocus: boolean) => void): void {
    this.blockedPopupsHandler.setOnDismiss(callback);
  }

  updateBlockedPopups(data: BlockedPopupsPanelData): void {
    if (!this.visibleOverlays.has('blocked-popups')) return;
    this.blockedPopupsHandler.update(this.webContentsViewInstance.webContents, data);
  }

  // URL autocomplete: push live updates while the panel is visible
  updateUrlAutocomplete(data: { results: UrlAutocompleteSuggestion[]; activeIndex: number }): void {
    if (!this.visibleOverlays.has('url-autocomplete')) return;
    this.urlAutocompleteHandler.update(this.webContentsViewInstance.webContents, data);
  }
}

import { app, BrowserWindow, ipcMain, screen } from 'electron';
import {
  MainToRendererEventsForBrowserIPC,
  RendererToMainEventsForBrowserIPC,
} from '../../constants/app-constants';
import { AppWindow } from './app-window';
import { AppWindowManager } from './app-window-manager';
import type { TabDragInfo, TabDragOutcome } from '../../types/tab-drag-types';

interface TabDragSession {
  sourceWindowId: string;
  tabId: string;
  info: TabDragInfo;
  // Dragged with the system's drag session (macOS): the strips take the drop
  // themselves, and nothing here follows the pointer.
  native: boolean;
  // Something took a native drop that no strip has claimed yet: waiting a
  // moment for the strip's word (TAB_DRAG_DROP) before giving up.
  claimTimer: ReturnType<typeof setTimeout> | null;
  // The pointer is out of the source window's strip: a drop moves the tab to
  // another window, or into a new one.
  detached: boolean;
  // The window whose strip the pointer is over, and the index there the tab
  // would drop at (null until that window has said).
  target: { windowId: string; index: number | null } | null;
  // The tab drawn under the pointer while it's out of the strip.
  preview: BrowserWindow | null;
  previewLoaded: boolean;
}

// A tab dragged in its window's strip reorders there (the strip handles that
// itself). Dragged out of the strip, it shows under the pointer, and dropped
// it moves with its page running: onto another window's strip, into that
// window where it's dropped; anywhere else, into a new window of the source
// window's size, where it's dropped. Private windows only reorder.
//
// On macOS a tab is dragged with the system's drag session instead, the one
// Finder and Safari use: it carries on when the user swipes to another Space
// or full-screen window, which a drag the strip follows itself can't (the
// window it started in leaves the screen and the drag ends). The system draws
// the tab under the pointer, and the strip the tab is dropped on reports the
// drop itself (TAB_DRAG_DROP).
export abstract class TabDragManager {
  // The tab strip's height (.tab-bar in browser-layout/index.css): a drop
  // above this line in a window's content area lands in its strip.
  private static readonly STRIP_HEIGHT = 40;
  // How far past its own strip a native drag can end and still count as put
  // back (tab-drag.ts takes a tab out of the strip at the same distance).
  private static readonly DETACH_DISTANCE = 24;
  // How long a claimed native drop waits for the strip that took it.
  private static readonly CLAIM_WAIT_MS = 1000;
  // --n-toolbar, which the preview paints: no white flash before it has.
  private static readonly PREVIEW_BACKGROUND = '#f6f6f7';
  private static session: TabDragSession | null = null;

  static init(): void {
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.TAB_DRAG_START,
      (event, appWindowId: string, tabId: string, info: TabDragInfo) =>
        TabDragManager.start(event, appWindowId, tabId, info)
    );
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.TAB_DRAG_MOVE,
      (event, appWindowId: string, tabId: string, detached: boolean) =>
        TabDragManager.move(event, appWindowId, tabId, detached)
    );
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.TAB_DRAG_END,
      (event, appWindowId: string, tabId: string, outcome: TabDragOutcome) => {
        TabDragManager.end(event, appWindowId, tabId, outcome).catch((e) =>
          console.error('Failed to drop the dragged tab:', e)
        );
      }
    );
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.TAB_DROP_INDEX,
      (event, appWindowId: string, index: number) =>
        TabDragManager.dropIndex(event, appWindowId, index)
    );
    ipcMain.on(
      RendererToMainEventsForBrowserIPC.TAB_DRAG_DROP,
      (event, appWindowId: string, index: number) => {
        TabDragManager.nativeDrop(event, appWindowId, index).catch((e) =>
          console.error('Failed to drop the dragged tab:', e)
        );
      }
    );
  }

  // On Wayland a window can't learn where the pointer is on screen, nor place
  // itself: no preview and no dropping onto another window there. A tab
  // dropped out of its strip opens a new window, where the compositor puts it.
  private static canTrackPointer(): boolean {
    return !(
      process.platform === 'linux' &&
      !!process.env.WAYLAND_DISPLAY &&
      app.commandLine.getSwitchValue('ozone-platform') !== 'x11'
    );
  }

  // The window whose chrome sent the message. Built-in pages share the
  // chrome's preload, so the sender is checked, not just the id it gives.
  private static chromeWindow(event: Electron.IpcMainEvent, appWindowId: string): AppWindow | null {
    const window = AppWindowManager.getWindowById(appWindowId);
    const chrome = window?.getBrowserWindowInstance()?.webContents;
    return chrome && chrome === event.sender ? window : null;
  }

  private static currentSession(
    event: Electron.IpcMainEvent,
    appWindowId: string,
    tabId: string
  ): TabDragSession | null {
    const session = TabDragManager.session;
    if (!session || session.sourceWindowId !== appWindowId || session.tabId !== tabId) return null;
    return TabDragManager.chromeWindow(event, appWindowId) ? session : null;
  }

  private static start(
    event: Electron.IpcMainEvent,
    appWindowId: string,
    tabId: string,
    info: TabDragInfo
  ): void {
    const window = TabDragManager.chromeWindow(event, appWindowId);
    if (!window || window.isPrivate || !window.getTabById(tabId)) return;
    const numbers = [
      info?.width,
      info?.height,
      info?.grabX,
      info?.grabY,
      info?.windowGrabX,
      info?.windowGrabY,
    ];
    if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return;
    // A drag that never ended (its window went mid-drag) ends now.
    TabDragManager.finish();
    const width = Math.round(Math.min(Math.max(info.width, 24), 480));
    const height = Math.round(Math.min(Math.max(info.height, 24), 64));
    const native = info.native === true;
    TabDragManager.session = {
      sourceWindowId: appWindowId,
      tabId,
      info: {
        width,
        height,
        grabX: Math.min(Math.max(info.grabX, 0), width),
        grabY: Math.min(Math.max(info.grabY, 0), height),
        windowGrabX: info.windowGrabX,
        windowGrabY: info.windowGrabY,
      },
      native,
      claimTimer: null,
      detached: false,
      target: null,
      preview: null,
      previewLoaded: false,
    };
    // Every normal window's strip takes the tab while it's dragged, wherever
    // the user takes it.
    if (native) {
      TabDragManager.broadcastActive(true, !!window.getTabById(tabId)?.getIsPinned());
    }
  }

  private static move(
    event: Electron.IpcMainEvent,
    appWindowId: string,
    tabId: string,
    detached: boolean
  ): void {
    const session = TabDragManager.currentSession(event, appWindowId, tabId);
    if (!session || session.native) return;
    const source = AppWindowManager.getWindowById(appWindowId);
    const tab = source?.getTabById(tabId);
    if (!source || !tab) {
      TabDragManager.finish();
      return;
    }
    session.detached = !!detached;
    if (!session.detached || !TabDragManager.canTrackPointer()) {
      TabDragManager.setTarget(session, null);
      TabDragManager.hidePreview(session);
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const target = TabDragManager.findDropTarget(source, cursor);
    TabDragManager.setTarget(session, target);
    if (target) {
      const content = target.getBrowserWindowInstance().getContentBounds();
      target
        .getBrowserWindowInstance()
        .webContents.send(MainToRendererEventsForBrowserIPC.TAB_DRAG_HOVER, {
          x: cursor.x - content.x,
          isPinned: tab.getIsPinned(),
        });
    }
    // The only tab of a window goes nowhere unless onto another window, so
    // nothing follows the pointer elsewhere.
    if (target || source.getTabCount() > 1) {
      TabDragManager.showPreview(session, cursor);
    } else {
      TabDragManager.hidePreview(session);
    }
  }

  private static async end(
    event: Electron.IpcMainEvent,
    appWindowId: string,
    tabId: string,
    outcome: TabDragOutcome
  ): Promise<void> {
    const session = TabDragManager.currentSession(event, appWindowId, tabId);
    if (!session) return;
    if (session.native) {
      TabDragManager.endNative(session, outcome);
      return;
    }
    const lastTarget = session.target;
    TabDragManager.finish();
    if (outcome !== 'drop') return;
    const source = AppWindowManager.getWindowById(appWindowId);
    if (!source || source.isPrivate || !source.getTabById(tabId)) return;

    const cursor = screen.getCursorScreenPoint();
    const target = TabDragManager.findDropTarget(source, cursor);
    if (target) {
      // Where the target's strip last put it; at the end if it hasn't said.
      const index =
        lastTarget?.windowId === target.id && lastTarget.index !== null
          ? lastTarget.index
          : undefined;
      await AppWindowManager.moveTabToWindow(source, tabId, target, index);
      return;
    }
    AppWindowManager.moveTabToNewWindow(
      source,
      tabId,
      TabDragManager.newWindowBounds(source, cursor, session.info)
    );
  }

  // A native drag has ended in its own strip. Claimed by something, it waits
  // for the strip that took it (its TAB_DRAG_DROP can come just after); if it
  // was a page or another app, the tab stays. Unclaimed, it was let go where
  // nothing takes a tab: back in place over its own strip (or after Esc there),
  // in a new window anywhere else.
  private static endNative(session: TabDragSession, outcome: TabDragOutcome): void {
    if (outcome === 'claimed') {
      if (session.claimTimer) return;
      session.claimTimer = setTimeout(() => {
        if (TabDragManager.session === session) TabDragManager.finish();
      }, TabDragManager.CLAIM_WAIT_MS);
      return;
    }
    TabDragManager.finish();
    if (outcome !== 'unclaimed') return;
    const source = AppWindowManager.getWindowById(session.sourceWindowId);
    const sourceWindow = source?.getBrowserWindowInstance();
    if (!source || !sourceWindow || source.isPrivate || !source.getTabById(session.tabId)) return;
    const cursor = screen.getCursorScreenPoint();
    const content = sourceWindow.getContentBounds();
    const reach = TabDragManager.DETACH_DISTANCE;
    const overOwnStrip = TabDragManager.contains(
      {
        x: content.x - reach,
        y: content.y - reach,
        width: content.width + 2 * reach,
        height: TabDragManager.STRIP_HEIGHT + 2 * reach,
      },
      cursor
    );
    if (overOwnStrip) return;
    AppWindowManager.moveTabToNewWindow(
      source,
      session.tabId,
      TabDragManager.newWindowBounds(source, cursor, session.info)
    );
  }

  // A natively dragged tab was dropped on this window's strip, at index.
  private static async nativeDrop(
    event: Electron.IpcMainEvent,
    appWindowId: string,
    index: number
  ): Promise<void> {
    const session = TabDragManager.session;
    if (!session?.native) return;
    const target = TabDragManager.chromeWindow(event, appWindowId);
    if (!target || target.isPrivate) return;
    const source = AppWindowManager.getWindowById(session.sourceWindowId);
    const tabId = session.tabId;
    TabDragManager.finish();
    if (!source || source === target) return;
    const at = Number.isInteger(index) && index >= 0 ? index : undefined;
    await AppWindowManager.moveTabToWindow(source, tabId, target, at);
  }

  private static broadcastActive(active: boolean, isPinned: boolean): void {
    for (const window of AppWindowManager.getWindows()) {
      if (window.isPrivate) continue;
      window
        .getBrowserWindowInstance()
        ?.webContents.send(MainToRendererEventsForBrowserIPC.TAB_DRAG_ACTIVE, {
          active,
          isPinned,
        });
    }
  }

  // The hovered window's strip says where the tab would go.
  private static dropIndex(event: Electron.IpcMainEvent, appWindowId: string, index: number): void {
    const target = TabDragManager.session?.target;
    if (!target || target.windowId !== appWindowId) return;
    if (!TabDragManager.chromeWindow(event, appWindowId)) return;
    target.index = Number.isInteger(index) && index >= 0 ? index : null;
  }

  // Ends the drag: the preview goes, and the hovered strip drops its marker
  // (every strip stops taking a native drag).
  private static finish(): void {
    const session = TabDragManager.session;
    if (!session) return;
    TabDragManager.session = null;
    if (session.claimTimer) clearTimeout(session.claimTimer);
    session.claimTimer = null;
    TabDragManager.setTarget(session, null);
    if (session.preview && !session.preview.isDestroyed()) session.preview.destroy();
    session.preview = null;
    if (session.native) TabDragManager.broadcastActive(false, false);
  }

  // The window in front at the pointer, if the pointer is over its strip and
  // the tab can move there. The source window is in front while its tab is
  // dragged, so nothing under it counts; past it, the most recently focused
  // window at the pointer is taken to be the one in front.
  private static findDropTarget(source: AppWindow, cursor: Electron.Point): AppWindow | null {
    if (!TabDragManager.canTrackPointer()) return null;
    const sourceWindow = source.getBrowserWindowInstance();
    if (!sourceWindow || TabDragManager.contains(sourceWindow.getBounds(), cursor)) return null;
    for (const window of AppWindowManager.getWindowsByRecentFocus()) {
      if (window === source) continue;
      const browserWindow = window.getBrowserWindowInstance();
      if (!browserWindow || browserWindow.isDestroyed()) continue;
      if (!browserWindow.isVisible() || browserWindow.isMinimized()) continue;
      const content = browserWindow.getContentBounds();
      if (!TabDragManager.contains(content, cursor)) continue;
      if (window.isPrivate || cursor.y >= content.y + TabDragManager.STRIP_HEIGHT) return null;
      return window;
    }
    return null;
  }

  private static setTarget(session: TabDragSession, target: AppWindow | null): void {
    const current = session.target?.windowId ?? null;
    if (current === (target?.id ?? null)) return;
    if (current) {
      AppWindowManager.getWindowById(current)
        ?.getBrowserWindowInstance()
        ?.webContents.send(MainToRendererEventsForBrowserIPC.TAB_DRAG_LEAVE);
    }
    session.target = target ? { windowId: target.id, index: null } : null;
  }

  // A window of the source window's size (its size before it was maximized
  // or made full screen), with the tab under the pointer, kept on the screen
  // the pointer is on.
  private static newWindowBounds(
    source: AppWindow,
    cursor: Electron.Point,
    info: TabDragInfo
  ): Electron.Rectangle {
    const sourceWindow = source.getBrowserWindowInstance();
    const size =
      sourceWindow.isMaximized() || sourceWindow.isFullScreen()
        ? sourceWindow.getNormalBounds()
        : sourceWindow.getBounds();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    const width = Math.min(size.width, area.width);
    const height = Math.min(size.height, area.height);
    const clamp = (value: number, min: number, max: number) =>
      Math.min(Math.max(Math.round(value), min), max);
    return {
      x: clamp(cursor.x - info.windowGrabX, area.x, area.x + area.width - width),
      y: clamp(cursor.y - info.windowGrabY, area.y, area.y + area.height - height),
      width,
      height,
    };
  }

  // The dragged tab, drawn in a small window that follows the pointer. It
  // takes no focus or clicks, and goes when the drag ends.
  private static showPreview(session: TabDragSession, cursor: Electron.Point): void {
    const { info } = session;
    const x = Math.round(cursor.x - info.grabX);
    const y = Math.round(cursor.y - info.grabY);
    if (session.preview && !session.preview.isDestroyed()) {
      session.preview.setPosition(x, y);
      if (session.previewLoaded && !session.preview.isVisible()) session.preview.showInactive();
      return;
    }
    const tab = AppWindowManager.getWindowById(session.sourceWindowId)?.getTabById(session.tabId);
    if (!tab) return;
    const preview = new BrowserWindow({
      x,
      y,
      width: info.width,
      height: info.height,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      roundedCorners: false,
      backgroundColor: TabDragManager.PREVIEW_BACKGROUND,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    preview.setIgnoreMouseEvents(true);
    if (process.platform === 'darwin') preview.setAlwaysOnTop(true, 'pop-up-menu');
    session.preview = preview;
    preview.webContents.once('did-finish-load', () => {
      session.previewLoaded = true;
      if (TabDragManager.session !== session || !session.detached) return;
      if (!preview.isDestroyed()) preview.showInactive();
    });
    const data = {
      title: tab.getTitle(),
      url: tab.getUrl(),
      faviconUrl: tab.getFaviconUrl(),
      pinned: tab.getIsPinned(),
    };
    preview
      .loadURL(`${TAB_DRAG_PREVIEW_WEBPACK_ENTRY}#${encodeURIComponent(JSON.stringify(data))}`)
      .catch(() => {
        /* the drag ended first */
      });
  }

  private static hidePreview(session: TabDragSession): void {
    if (session.preview && !session.preview.isDestroyed() && session.preview.isVisible()) {
      session.preview.hide();
    }
  }

  private static contains(rect: Electron.Rectangle, point: Electron.Point): boolean {
    return (
      point.x >= rect.x &&
      point.x < rect.x + rect.width &&
      point.y >= rect.y &&
      point.y < rect.y + rect.height
    );
  }
}

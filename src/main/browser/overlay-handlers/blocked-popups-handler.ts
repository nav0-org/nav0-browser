import { WebContents } from 'electron';
import { MainToRendererEventsForBrowserIPC } from '../../../constants/app-constants';
import { BlockedPopupsPanelData } from '../../../types/blocked-popup-types';
import { OverlayHandler } from './overlay-handler';

// The popover the address field's blocked pop-up indicator opens: the pop-ups
// the page had refused, each with Open, and "Always allow" for the site.
export class BlockedPopupsHandler implements OverlayHandler {
  // returnFocus: hand focus back to the indicator (closed with Esc).
  private onDismiss: ((returnFocus: boolean) => void) | null = null;
  private _isVisible = false;

  setOnDismiss(callback: (returnFocus: boolean) => void): void {
    this.onDismiss = callback;
  }

  setupListeners(webContents: WebContents): void {
    // Esc closes it, while it's the panel showing, and focus goes back to
    // the indicator.
    webContents.on('before-input-event', (_event, input) => {
      if (this._isVisible && input.key === 'Escape' && input.type === 'keyDown') {
        this.onDismiss?.(true);
      }
    });

    // So does focus going elsewhere (another window, the page).
    webContents.on('blur', () => {
      if (this._isVisible) this.onDismiss?.(false);
    });
  }

  onShow(webContents: WebContents, data?: BlockedPopupsPanelData): void {
    if (!data) return;
    this._isVisible = true;
    webContents.send(MainToRendererEventsForBrowserIPC.SHOW_OVERLAY_PANEL, {
      type: 'blocked-popups',
      data,
    });
    // Take keyboard focus, so Tab reaches the panel's buttons and Esc works.
    webContents.focus();
  }

  // The list changed while the panel is open (one opened, the site allowed,
  // another pop-up refused): draw it again, leaving focus where it is.
  update(webContents: WebContents, data: BlockedPopupsPanelData): void {
    if (!this._isVisible) return;
    webContents.send(MainToRendererEventsForBrowserIPC.SHOW_OVERLAY_PANEL, {
      type: 'blocked-popups',
      data,
    });
  }

  onHide(webContents: WebContents): void {
    this._isVisible = false;
    webContents.send(MainToRendererEventsForBrowserIPC.HIDE_OVERLAY_PANEL, {
      type: 'blocked-popups',
    });
  }
}

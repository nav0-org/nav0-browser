import { v4 as uuid } from 'uuid';
import { DataStoreConstants } from '../../constants/app-constants';
import { DataStoreManager } from '../database/data-store-manager';
import { BrowserSettings, DEFAULT_BROWSER_SETTINGS } from '../../types/settings-types';
import { BlockedPopup, BlockedPopupRow, BlockedPopupsSite } from '../../types/blocked-popup-types';

// The pop-up rules' site lists (Settings → Pop-up Windows) and the record of
// pop-ups they refused on a page, which the address field's blocked pop-up
// indicator shows. Which pop-ups are refused is decided in Tab
// (attachWindowOpenHandling()).
export abstract class PopupBlockerManager {
  // A page that keeps calling window.open shouldn't grow the list without end:
  // past this many the oldest go.
  static readonly MAX_RECORDED = 25;

  static getSettings(): BrowserSettings {
    const stored = DataStoreManager.get(DataStoreConstants.BROWSER_SETTINGS) as BrowserSettings;
    return { ...DEFAULT_BROWSER_SETTINGS, ...stored };
  }

  // What the pop-up rules go by: the settings, or the defaults if the store
  // can't be read, so the rules fall back to Smart rather than fail. Never
  // the base for a write.
  static getRuleSettings(): BrowserSettings {
    try {
      return PopupBlockerManager.getSettings();
    } catch {
      return { ...DEFAULT_BROWSER_SETTINGS };
    }
  }

  static hostOf(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  // A list entry covers its host and every subdomain of it, ignoring case and
  // surrounding space: "example.com" covers "www.example.com".
  static siteListMatches(sites: string[] | undefined, hostname: string): boolean {
    if (!hostname) return false;
    return (sites || []).some((site) => {
      const d = site.toLowerCase().trim();
      return hostname === d || hostname.endsWith('.' + d);
    });
  }

  // Whether the allowed list changes what is blocked: only under Block
  // pop-ups. Every page, listed or not, is held to three pop-ups a minute
  // first (Tab.attachWindowOpenHandling()), and under Smart a page within
  // that cap is let through anyway, so there the list lifts nothing.
  static allowedListInForce(s: BrowserSettings): boolean {
    return s.popupPolicy === 'block';
  }

  // The site a blocked pop-up is listed under: the host of the page that
  // tried to open it, a web page's only ('' otherwise). Usually the tab's
  // page, but a pop-up window the page opened can try too.
  static siteOf(openerUrl: string): string {
    return PopupBlockerManager.canOpen(openerUrl) ? PopupBlockerManager.hostOf(openerUrl) : '';
  }

  // Adds a site to the allowed list, as Settings would, if the list is in
  // force (Block) and doesn't cover it yet. Never called for a private
  // window: the list is saved to disk.
  static allowSite(site: string): boolean {
    if (!site) return false;
    const s = PopupBlockerManager.getSettings();
    if (!PopupBlockerManager.allowedListInForce(s)) return false;
    if (PopupBlockerManager.siteListMatches(s.popupAllowedSites, site)) return false;
    s.popupAllowedSites = [...(s.popupAllowedSites || []), site];
    DataStoreManager.set(DataStoreConstants.BROWSER_SETTINGS, s);
    return true;
  }

  // A refused pop-up goes to the end of the page's list. The same URL again
  // moves to the end and keeps its id (an open panel's Open still finds it),
  // and the oldest drop off past MAX_RECORDED. The same pop-up as the last
  // one, from the same site, returns the list itself: nothing changed.
  static record(list: BlockedPopup[], url: string, openerUrl: string): BlockedPopup[] {
    const site = PopupBlockerManager.siteOf(openerUrl);
    const last = list[list.length - 1];
    if (last && last.url === url && last.site === site) return list;
    const earlier = list.find((p) => p.url === url);
    const next = list.filter((p) => p !== earlier);
    next.push({ id: earlier?.id ?? uuid(), url, site });
    return next.slice(-PopupBlockerManager.MAX_RECORDED);
  }

  // Opening from the panel is a link the user follows: web pages only, never
  // about:, data:, blob:, javascript:, file: or a built-in page.
  static canOpen(url: string): boolean {
    try {
      const { protocol } = new URL(url);
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }

  static toRows(list: BlockedPopup[]): BlockedPopupRow[] {
    return list.map((p) => ({
      ...p,
      host: PopupBlockerManager.hostOf(p.url) || p.url,
      canOpen: PopupBlockerManager.canOpen(p.url),
    }));
  }

  // The sites the listed pop-ups came from, in the order they first appear:
  // each one "Always Allow" can be offered for. offerAlwaysAllow is false in
  // a private window.
  static toSites(list: BlockedPopup[], offerAlwaysAllow: boolean): BlockedPopupsSite[] {
    const s = PopupBlockerManager.getRuleSettings();
    const listInForce = PopupBlockerManager.allowedListInForce(s);
    const hosts = [...new Set(list.map((p) => p.site).filter((site) => !!site))];
    return hosts.map((host) => {
      const isAllowed =
        listInForce && PopupBlockerManager.siteListMatches(s.popupAllowedSites, host);
      return { host, isAllowed, canAlwaysAllow: offerAlwaysAllow && listInForce && !isAllowed };
    });
  }
}

// A pop-up the pop-up rules refused (Settings → Pop-up Windows), as the
// address-field indicator's panel lists it. Kept in memory with its tab, for
// the page that tried to open it, and never written anywhere.
export interface BlockedPopup {
  id: string;
  url: string;
  // The host of the page that tried to open it ('' unless a web page): the
  // site "Always allow" adds. Usually the tab's page; a pop-up window the page
  // opened can try too.
  site: string;
}

export interface BlockedPopupRow extends BlockedPopup {
  // The pop-up's host, or its whole URL when it has none (about:blank).
  host: string;
  // Only http(s) pop-ups can be opened from the panel.
  canOpen: boolean;
}

// A site the listed pop-ups came from.
export interface BlockedPopupsSite {
  host: string;
  // On the allowed list (it may have just been added).
  isAllowed: boolean;
  // "Always allow" is offered for it: a normal window, the Block or Smart
  // policy (Allow all has no allowed list), and the site isn't on the list.
  canAlwaysAllow: boolean;
}

export interface BlockedPopupsPanelData {
  tabId: string;
  popups: BlockedPopupRow[];
  // Normally one: the page's own site.
  sites: BlockedPopupsSite[];
}

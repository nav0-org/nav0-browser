import './blocked-popups.css';
import type {
  BlockedPopupsPanelData,
  BlockedPopupsSite,
} from '../../../../types/blocked-popup-types';

// The popover of the address field's blocked pop-up indicator (DESIGN.md
// §4.4): the pop-ups the page tried to open, each with Open, then "Always
// Allow Pop-ups from <site>" for each site they came from (never in a private
// window). Everything from the
// page (URLs, hosts) goes in as text, never as HTML. Lucide icons: 16 px in
// the title, 14 px for close and the note; overlay/index.ts converts them
// after init and after every show().

let containerEl: HTMLElement;
let panelEl: HTMLElement;
let detailEl: HTMLElement;
let listEl: HTMLElement;
let footerEl: HTMLElement;
let current: BlockedPopupsPanelData | null = null;

const BLOCKED_POPUPS_HTML = `
  <div
    class="blocked-popups-panel"
    id="bp-panel"
    role="dialog"
    aria-labelledby="bp-title"
    aria-describedby="bp-detail"
    tabindex="-1"
  >
    <div class="blocked-popups-header">
      <span class="blocked-popups-header-icon"><i data-lucide="ban" width="16" height="16"></i></span>
      <strong id="bp-title">Pop-ups Blocked</strong>
      <button class="blocked-popups-close" id="bp-close" title="Close" aria-label="Close">
        <i data-lucide="x" width="14" height="14"></i>
      </button>
    </div>
    <p class="blocked-popups-detail" id="bp-detail"></p>
    <ul class="blocked-popups-list" id="bp-list"></ul>
    <div class="blocked-popups-footer" id="bp-footer"></div>
  </div>
`;

const hidePanel = (): void => {
  window.BrowserAPI.hideBlockedPopups(window.BrowserAPI.appWindowId);
};

function renderRow(data: BlockedPopupsPanelData, popup: BlockedPopupsPanelData['popups'][number]) {
  const row = document.createElement('li');
  row.className = 'blocked-popups-row';

  const text = document.createElement('div');
  text.className = 'blocked-popups-row-text';
  text.title = popup.url;
  const host = document.createElement('span');
  host.className = 'blocked-popups-host';
  host.textContent = popup.host;
  const url = document.createElement('span');
  url.className = 'blocked-popups-url';
  url.textContent = popup.url;
  text.append(host, url);
  row.append(text);

  if (popup.canOpen) {
    const open = document.createElement('button');
    open.className = 'btn btn-sm btn-secondary blocked-popups-open';
    open.textContent = 'Open';
    open.setAttribute('aria-label', `Open ${popup.url} in a new tab`);
    open.addEventListener('click', () => {
      window.BrowserAPI.openBlockedPopup(window.BrowserAPI.appWindowId, data.tabId, popup.id);
    });
    row.append(open);
  }
  return row;
}

// Per site the pop-ups came from (normally just the page's): "Always Allow",
// or once the site is on the allowed list, a note saying so.
function renderSite(data: BlockedPopupsPanelData, site: BlockedPopupsSite): HTMLElement | null {
  if (site.isAllowed) {
    const note = document.createElement('p');
    note.className = 'blocked-popups-note';
    note.setAttribute('role', 'status');
    note.innerHTML = '<i data-lucide="check" width="14" height="14"></i>';
    const label = document.createElement('span');
    label.textContent = `Pop-ups from ${site.host} are allowed.`;
    note.append(label);
    return note;
  }
  if (!site.canAlwaysAllow) return null;
  const allow = document.createElement('button');
  allow.className = 'btn btn-sm btn-secondary blocked-popups-allow';
  const label = document.createElement('span');
  label.textContent = `Always Allow Pop-ups from ${site.host}`;
  allow.append(label);
  allow.addEventListener('click', () => {
    window.BrowserAPI.alwaysAllowPopups(window.BrowserAPI.appWindowId, data.tabId, site.host);
  });
  return allow;
}

function renderFooter(data: BlockedPopupsPanelData): void {
  footerEl.replaceChildren(
    ...data.sites.map((site) => renderSite(data, site)).filter((el): el is HTMLElement => !!el)
  );
  footerEl.hidden = footerEl.childElementCount === 0;
}

function render(data: BlockedPopupsPanelData): void {
  current = data;
  const n = data.popups.length;
  detailEl.textContent =
    n === 1 ? 'Nav0 blocked a pop-up on this page.' : `Nav0 blocked ${n} pop-ups on this page.`;
  listEl.replaceChildren(...data.popups.map((popup) => renderRow(data, popup)));
  renderFooter(data);
}

export function init(container: HTMLElement): void {
  containerEl = container;
  container.innerHTML = BLOCKED_POPUPS_HTML;

  panelEl = container.querySelector('#bp-panel') as HTMLElement;
  detailEl = container.querySelector('#bp-detail') as HTMLElement;
  listEl = container.querySelector('#bp-list') as HTMLElement;
  footerEl = container.querySelector('#bp-footer') as HTMLElement;

  (container.querySelector('#bp-close') as HTMLButtonElement).addEventListener('click', hidePanel);

  // A click outside the panel closes it; clicks inside stay there.
  container.addEventListener('click', hidePanel);
  panelEl.addEventListener('click', (e) => e.stopPropagation());
}

export function show(data?: BlockedPopupsPanelData): void {
  if (!data) return;
  // Shown afresh (the container is still hidden) or drawn again while open.
  const opening = containerEl.hasAttribute('hidden') || current?.tabId !== data.tabId;
  render(data);
  // Focus starts on the panel, so Tab reaches its buttons. Drawn again, it
  // stays where it was unless that button has gone (Open, Always Allow).
  // After this call: overlay/index.ts unhides the container once show()
  // returns, and a hidden element can't take focus.
  queueMicrotask(() => {
    if (opening || !panelEl.contains(document.activeElement)) {
      panelEl.focus({ preventScroll: true });
    }
  });
}

export function hide(): void {
  current = null;
}

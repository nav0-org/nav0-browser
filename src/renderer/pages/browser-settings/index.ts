import './index.css';
import { createIcons, icons } from 'lucide';
import {
  BrowserSettings,
  DEFAULT_BROWSER_SETTINGS,
  DEFAULT_SEARCH_ENGINES,
  defaultSpellCheckEnabled,
  DEFAULT_FILTER_LISTS,
  DEFAULT_KEYBOARD_SHORTCUTS,
  USER_AGENT_PRESETS,
  SearchEngineConfig,
  FilterListConfig,
  KeyboardShortcutAction,
} from '../../../types/settings-types';
import { FaviconTile } from '../../common/favicon-tile';
import { ChipRow } from '../../common/chip-row';

// ---- Globals ----
let settings: BrowserSettings = pageDefaults();
let shortcuts: KeyboardShortcutAction[] = [...DEFAULT_KEYBOARD_SHORTCUTS];
let activeFilter = 'all';

// Lucide icon per shortcut category — surfaced on the toolbar filter pills.
const SHORTCUT_CATEGORY_ICONS: Record<string, string> = {
  Tabs: 'file-plus-2',
  Window: 'app-window',
  Navigation: 'compass',
  Utilities: 'wrench',
  Bookmarks: 'bookmark',
  Developer: 'code',
  View: 'eye',
};

const isMac = (window as any).DataStoreAPI?.platform === 'darwin';

// ---- Init ----
document.addEventListener('DOMContentLoaded', async () => {
  // Before loading, so a change main makes meanwhile isn't missed.
  window.BrowserAPI.onBrowserSettingsChanged?.(reloadChangedSettings);
  await loadSettings();
  const safeInit = (fn: () => void, name: string) => {
    try {
      fn();
    } catch (e) {
      console.error(`Failed to init ${name}:`, e);
    }
  };
  safeInit(initSidebarNavigation, 'sidebar');
  safeInit(initGeneralSettings, 'general');
  safeInit(initSpellCheckSettings, 'spell-check');
  safeInit(initStartupSettings, 'startup');
  safeInit(initSearchSettings, 'search');
  safeInit(initCookieSettings, 'cookies');
  safeInit(initAdBlockerSettings, 'adblocker');
  safeInit(initPopupSettings, 'popups');
  safeInit(initDataRetentionSettings, 'data-retention');
  safeInit(initUserAgentSettings, 'user-agent');
  safeInit(initNetworkSettings, 'network');
  safeInit(initKeyboardShortcuts, 'shortcuts');
  safeInit(initPermissionsSettings, 'permissions');
  safeInit(initDeveloperSettings, 'developer');
  safeInit(initSettingsSearch, 'search-bar');
  createIcons({ icons });
});

// ---- Settings Load/Save ----
// The defaults, with the ones that depend on the platform worked out for this
// one: this page has no `process`, so DEFAULT_BROWSER_SETTINGS can't.
function pageDefaults(): BrowserSettings {
  const platform = window.BrowserAPI?.platform;
  return { ...DEFAULT_BROWSER_SETTINGS, spellCheckEnabled: defaultSpellCheckEnabled(platform) };
}

async function loadSettings() {
  const stored = await (window as any).DataStoreAPI.get('browser-settings');
  if (stored && typeof stored === 'object') {
    settings = { ...pageDefaults(), ...stored };
  }
}

// Main changed some settings itself ("Always Allow" on the blocked pop-up
// indicator). saveSettings() writes this page's whole copy, so take those
// keys from the store now, or the next change made here would put the old
// values back; then show them.
async function reloadChangedSettings({ keys }: { keys: string[] }) {
  const stored = await window.DataStoreAPI.get('browser-settings');
  if (!stored || typeof stored !== 'object') return;
  const fresh: BrowserSettings = { ...DEFAULT_BROWSER_SETTINGS, ...stored };
  const changed = keys.filter((key): key is keyof BrowserSettings => key in fresh);
  for (const key of changed) Object.assign(settings, { [key]: fresh[key] });
  if (changed.includes('popupAllowedSites')) renderPopupAllowedSites();
  if (changed.includes('popupBlockedSites')) renderPopupBlockedSites();
}

async function saveSettings() {
  await (window as any).DataStoreAPI.set('browser-settings', settings);
  await (window as any).BrowserAPI.applySettings();
}

function showToast(message: string) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  // One toast at a time, inside the page's persistent status region.
  document.getElementById('toast-region')?.replaceChildren(toast);
  setTimeout(() => toast.remove(), 2000);
}

// ---- Sidebar Navigation ----
function initSidebarNavigation() {
  const links = document.querySelectorAll('.sidebar-link');
  links.forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const section = (link as HTMLElement).dataset.section;
      activateSection(section);
    });
  });
  // Activate first section
  activateSection('general');
}

function activateSection(sectionId: string) {
  document.querySelectorAll('.settings-section').forEach((s) => s.classList.remove('active'));
  document.querySelectorAll('.sidebar-link').forEach((l) => l.classList.remove('active'));
  const section = document.getElementById(`section-${sectionId}`);
  const link = document.querySelector(`.sidebar-link[data-section="${sectionId}"]`);
  if (section) section.classList.add('active');
  if (link) link.classList.add('active');
  document.dispatchEvent(new CustomEvent('settings-section-activated', { detail: { sectionId } }));
}

// ---- Startup Settings ----
function initStartupSettings() {
  const radios = document.querySelectorAll(
    'input[name="startup-mode"]'
  ) as NodeListOf<HTMLInputElement>;
  const pagesContainer = document.getElementById('startup-pages-container');

  // Set initial state from saved settings
  radios.forEach((r) => {
    if (r.value === (settings.startupMode || 'continue')) r.checked = true;
  });
  if (pagesContainer) {
    pagesContainer.hidden = settings.startupMode !== 'specific-pages';
  }

  // Radio change handler
  radios.forEach((radio) => {
    radio.addEventListener('change', () => {
      settings.startupMode = radio.value as BrowserSettings['startupMode'];
      if (pagesContainer) {
        pagesContainer.hidden = radio.value !== 'specific-pages';
      }
      saveSettings();
      showToast('Startup setting updated');
    });
  });

  // Render startup pages list
  renderStartupPages();

  // Add page button
  document.getElementById('add-startup-page-btn')?.addEventListener('click', () => {
    const input = document.getElementById('startup-page-input') as HTMLInputElement;
    let url = input.value.trim();
    if (!url) return;
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      url = 'https://' + url;
    }
    try {
      new URL(url);
    } catch {
      showToast('Please enter a valid URL');
      return;
    }
    if (!settings.startupPages) settings.startupPages = [];
    settings.startupPages.push(url);
    saveSettings();
    input.value = '';
    renderStartupPages();
    showToast('Startup page added');
  });
}

function renderStartupPages() {
  const container = document.getElementById('startup-pages-list');
  if (!container) return;
  container.innerHTML = '';

  (settings.startupPages || []).forEach((url, idx) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="list-item-content">
        <div class="list-item-text">${escapeHtml(url)}</div>
      </div>
      <div class="list-item-actions">
        <button class="list-item-btn" data-idx="${idx}" title="Remove">
          <i data-lucide="x" width="14" height="14"></i>
        </button>
      </div>
    `;
    item.querySelector('.list-item-btn')?.addEventListener('click', () => {
      settings.startupPages.splice(idx, 1);
      saveSettings();
      renderStartupPages();
      showToast('Startup page removed');
    });
    container.appendChild(item);
  });

  createIcons({ icons });
}

// ---- Developer Settings ----
function initDeveloperSettings() {
  // Only this platform's shortcut, as the View menu's Toggle Developer Tools has it.
  const shortcut = document.getElementById('devtools-shortcut');
  if (shortcut) shortcut.textContent = isMac ? '⌥⌘I' : 'Ctrl+Shift+I';

  const toggle = document.getElementById('devtools-toggle') as HTMLInputElement;
  if (!toggle) return;
  toggle.checked = settings.devToolsEnabled || false;

  toggle.addEventListener('change', () => {
    settings.devToolsEnabled = toggle.checked;
    saveSettings();
    showToast(toggle.checked ? 'Developer tools enabled' : 'Developer tools disabled');
  });
}

// ---- Settings Search ----
function initSettingsSearch() {
  const searchInput = document.getElementById('settings-search') as HTMLInputElement;
  searchInput?.addEventListener('input', () => {
    const query = searchInput.value.toLowerCase().trim();
    if (!query) {
      // Show current active section
      document.querySelectorAll('.settings-section').forEach((s) => s.classList.remove('active'));
      const activeLink = document.querySelector('.sidebar-link.active');
      if (activeLink) {
        const sectionId = (activeLink as HTMLElement).dataset.section;
        const section = document.getElementById(`section-${sectionId}`);
        if (section) section.classList.add('active');
      }
      return;
    }
    // Find matching sections — look for .page-title first (new), fall back to .section-title (legacy)
    document.querySelectorAll('.settings-section').forEach((section) => {
      const keywords = (section as HTMLElement).dataset.keywords || '';
      const titleEl =
        section.querySelector('.page-title') || section.querySelector('.section-title');
      const title = titleEl?.textContent || '';
      const allText = (keywords + ' ' + title).toLowerCase();
      if (allText.indexOf(query) >= 0) {
        section.classList.add('active');
      } else {
        section.classList.remove('active');
      }
    });
  });
}

// ---- General Settings ----
function initGeneralSettings() {
  const pathDisplay = document.getElementById('download-path-display');
  const changeBtn = document.getElementById('change-download-path-btn');
  const resetBtn = document.getElementById('reset-download-path-btn');

  // The chosen folder, or the system's downloads folder when none is. The
  // path truncates in the middle: its head shrinks with an ellipsis and the
  // last folder stays whole; the tooltip holds the full path.
  async function updatePathDisplay() {
    if (!pathDisplay) return;
    const folder = settings.downloadPath || (await window.BrowserAPI.getDefaultDownloadFolder());
    const split = folder.search(/[\\/][^\\/]*$/);
    const head = document.createElement('span');
    head.className = 'setting-path-head';
    head.textContent = split > 0 ? folder.slice(0, split) : '';
    const tail = document.createElement('span');
    tail.className = 'setting-path-tail';
    tail.textContent = split > 0 ? folder.slice(split) : folder;
    pathDisplay.replaceChildren(head, tail);
    pathDisplay.title = folder;
  }

  updatePathDisplay();

  changeBtn?.addEventListener('click', async () => {
    const folder = await (window as any).BrowserAPI.selectDownloadFolder();
    if (folder) {
      settings.downloadPath = folder;
      saveSettings();
      updatePathDisplay();
      showToast('Downloads location updated');
    }
  });

  resetBtn?.addEventListener('click', () => {
    settings.downloadPath = '';
    saveSettings();
    updatePathDisplay();
    showToast('Downloads location reset to default');
  });
}

// ---- Spell Check Settings ----
function initSpellCheckSettings() {
  const toggle = document.getElementById('spellcheck-toggle') as HTMLInputElement;
  if (!toggle) return;
  // Only macOS checks spelling without downloading a dictionary.
  const description = document.getElementById('spellcheck-description');
  const macDescription = document.getElementById('spellcheck-description-mac');
  if (description) description.hidden = isMac;
  if (macDescription) macDescription.hidden = !isMac;

  toggle.checked = settings.spellCheckEnabled;
  toggle.addEventListener('change', () => {
    settings.spellCheckEnabled = toggle.checked;
    saveSettings();
    showToast(toggle.checked ? 'Spell check turned on' : 'Spell check turned off');
  });
}

// ---- Search Engine Settings ----
function initSearchSettings() {
  const select = document.getElementById('search-engine-select') as HTMLSelectElement;
  const suggestionsToggle = document.getElementById(
    'search-suggestions-toggle'
  ) as HTMLInputElement;

  // Build options (built-in + custom)
  rebuildEngineSelect();

  // Set current value
  select.value = settings.primarySearchEngine || 'DuckDuckGo';
  suggestionsToggle.checked = settings.showSearchSuggestions || false;

  select.addEventListener('change', () => {
    settings.primarySearchEngine = select.value;
    saveSettings();
    showToast(`Search engine set to ${select.value}`);
  });

  suggestionsToggle.addEventListener('change', () => {
    settings.showSearchSuggestions = suggestionsToggle.checked;
    saveSettings();
  });

  // Custom engines
  renderCustomEngines();

  document.getElementById('add-engine-btn')?.addEventListener('click', () => {
    const nameInput = document.getElementById('custom-engine-name') as HTMLInputElement;
    const urlInput = document.getElementById('custom-engine-url') as HTMLInputElement;
    const name = nameInput.value.trim();
    const url = urlInput.value.trim();
    if (!name || !url || url.indexOf('%s') === -1) {
      showToast('Please enter a name and URL with %s placeholder');
      return;
    }
    const engine: SearchEngineConfig = {
      id: 'custom-' + Date.now(),
      name,
      searchUrlTemplate: url,
      isBuiltIn: false,
    };
    if (!settings.customSearchEngines) settings.customSearchEngines = [];
    settings.customSearchEngines.push(engine);
    saveSettings();
    nameInput.value = '';
    urlInput.value = '';
    renderCustomEngines();
    rebuildEngineSelect();
    showToast(`Added "${name}" search engine`);
  });
}

function rebuildEngineSelect() {
  const select = document.getElementById('search-engine-select') as HTMLSelectElement;
  const currentValue = select.value || settings.primarySearchEngine || 'DuckDuckGo';
  select.innerHTML = '';

  DEFAULT_SEARCH_ENGINES.forEach((engine) => {
    const opt = document.createElement('option');
    opt.value = engine.name;
    opt.textContent = engine.name;
    select.appendChild(opt);
  });

  (settings.customSearchEngines || []).forEach((engine) => {
    const opt = document.createElement('option');
    opt.value = engine.name;
    opt.textContent = engine.name + ' (custom)';
    select.appendChild(opt);
  });

  select.value = currentValue;
}

function renderCustomEngines() {
  const container = document.getElementById('custom-engines-list');
  if (!container) return;
  container.innerHTML = '';

  (settings.customSearchEngines || []).forEach((engine, idx) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="list-item-content">
        <div>
          <div class="list-item-text">${escapeHtml(engine.name)}</div>
          <div class="list-item-description">${escapeHtml(engine.searchUrlTemplate)}</div>
        </div>
      </div>
      <div class="list-item-actions">
        <button class="list-item-btn" data-idx="${idx}" title="Remove"><i data-lucide="x" width="14" height="14"></i></button>
      </div>
    `;
    item.querySelector('.list-item-btn')?.addEventListener('click', () => {
      // If this was the default, reset to DuckDuckGo
      if (settings.primarySearchEngine === engine.name) {
        settings.primarySearchEngine = 'DuckDuckGo';
        const select = document.getElementById('search-engine-select') as HTMLSelectElement;
        select.value = 'DuckDuckGo';
      }
      settings.customSearchEngines.splice(idx, 1);
      saveSettings();
      renderCustomEngines();
      rebuildEngineSelect();
    });
    container.appendChild(item);
  });

  createIcons({ icons });
}

// ---- Cookie Settings ----
function initCookieSettings() {
  const radios = document.querySelectorAll(
    'input[name="cookie-policy"]'
  ) as NodeListOf<HTMLInputElement>;
  const exceptionsContainer = document.getElementById('cookie-exceptions-container');
  const blockAllToggle = document.getElementById('block-all-cookies-toggle') as HTMLInputElement;
  const clearOnCloseToggle = document.getElementById(
    'clear-cookies-close-toggle'
  ) as HTMLInputElement;
  const clearCookiesBtn = document.getElementById('clear-cookies-btn');

  // Set initial state
  radios.forEach((r) => {
    if (r.value === settings.cookiePolicy) r.checked = true;
  });
  blockAllToggle.checked = settings.blockAllCookies || false;
  clearOnCloseToggle.checked = settings.clearCookiesOnClose || false;

  // Show/hide exceptions
  exceptionsContainer.hidden = settings.cookiePolicy !== 'block-with-exceptions';

  radios.forEach((radio) => {
    radio.addEventListener('change', () => {
      settings.cookiePolicy = radio.value as BrowserSettings['cookiePolicy'];
      exceptionsContainer.hidden = radio.value !== 'block-with-exceptions';
      saveSettings();
      showToast('Cookie policy updated');
    });
  });

  blockAllToggle.addEventListener('change', () => {
    settings.blockAllCookies = blockAllToggle.checked;
    saveSettings();
  });

  clearOnCloseToggle.addEventListener('change', () => {
    settings.clearCookiesOnClose = clearOnCloseToggle.checked;
    saveSettings();
  });

  // Cookie exceptions
  renderCookieExceptions();

  document.getElementById('add-cookie-exception-btn')?.addEventListener('click', () => {
    const input = document.getElementById('cookie-exception-input') as HTMLInputElement;
    const domain = input.value.trim();
    if (!domain) return;
    if (!settings.cookieExceptions) settings.cookieExceptions = [];
    if (settings.cookieExceptions.indexOf(domain) === -1) {
      settings.cookieExceptions.push(domain);
      saveSettings();
      input.value = '';
      renderCookieExceptions();
    }
  });

  // Clear cookies button
  clearCookiesBtn?.addEventListener('click', async () => {
    if (confirm('Clear all cookies and site data now?')) {
      await (window as any).BrowserAPI.clearBrowsingData({
        timeRange: 'all-time',
        browsingHistory: false,
        downloadHistory: false,
        cookiesSiteData: true,
        cachedFiles: false,
        autofillData: false,
        savedPasswords: false,
        sitePermissions: false,
      });
      showToast('Cookies cleared');
      updateCookieCount();
    }
  });

  updateCookieCount();
}

async function updateCookieCount() {
  try {
    const result = await (window as any).BrowserAPI.getCookieCount();
    const display = document.getElementById('cookie-count-display');
    if (display && result) {
      display.textContent = `${result.count} cookies stored.`;
    }
  } catch {
    /* ignore */
  }
}

function renderCookieExceptions() {
  const container = document.getElementById('cookie-exceptions-list');
  if (!container) return;
  container.innerHTML = '';

  (settings.cookieExceptions || []).forEach((domain, idx) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="list-item-content"><span class="list-item-text">${escapeHtml(domain)}</span></div>
      <div class="list-item-actions">
        <button class="list-item-btn" title="Remove"><i data-lucide="x" width="14" height="14"></i></button>
      </div>
    `;
    item.querySelector('.list-item-btn')?.addEventListener('click', () => {
      settings.cookieExceptions.splice(idx, 1);
      saveSettings();
      renderCookieExceptions();
    });
    container.appendChild(item);
  });

  createIcons({ icons });
}

// ---- Ad-Blocker Settings ----
function initAdBlockerSettings() {
  const toggle = document.getElementById('adblocker-toggle') as HTMLInputElement;
  const details = document.getElementById('adblocker-details');

  toggle.checked = settings.adBlockerEnabled !== false;
  details.hidden = !toggle.checked;

  toggle.addEventListener('change', () => {
    settings.adBlockerEnabled = toggle.checked;
    details.hidden = !toggle.checked;
    saveSettings();
    showToast(toggle.checked ? 'Ad-blocker enabled' : 'Ad-blocker disabled');
  });

  renderFilterLists();
  renderAllowedSites();

  // Add custom filter list
  document.getElementById('add-filter-btn')?.addEventListener('click', () => {
    const input = document.getElementById('custom-filter-url') as HTMLInputElement;
    const url = input.value.trim();
    if (!url) return;
    const filterList: FilterListConfig = {
      id: 'custom-' + Date.now(),
      name: new URL(url).hostname,
      url,
      description: 'Custom filter list',
      enabled: true,
      isBuiltIn: false,
    };
    if (!settings.adBlockerFilterLists) settings.adBlockerFilterLists = [...DEFAULT_FILTER_LISTS];
    settings.adBlockerFilterLists.push(filterList);
    saveSettings();
    input.value = '';
    renderFilterLists();
    showToast('Filter list added');
  });

  // Add allowed site
  document.getElementById('add-allowed-site-btn')?.addEventListener('click', () => {
    const input = document.getElementById('allowed-site-input') as HTMLInputElement;
    const site = input.value.trim();
    if (!site) return;
    if (!settings.adBlockerAllowedSites) settings.adBlockerAllowedSites = [];
    if (settings.adBlockerAllowedSites.indexOf(site) === -1) {
      settings.adBlockerAllowedSites.push(site);
      saveSettings();
      input.value = '';
      renderAllowedSites();
    }
  });
}

function renderFilterLists() {
  const container = document.getElementById('filter-lists-container');
  if (!container) return;
  container.innerHTML = '';

  const lists = settings.adBlockerFilterLists || DEFAULT_FILTER_LISTS;
  lists.forEach((list, idx) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="list-item-content">
        <div class="list-item-text">${escapeHtml(list.name)}</div>
        <div class="list-item-description">${escapeHtml(list.description)}</div>
      </div>
      <div class="list-item-actions">
        <label class="toggle">
          <input type="checkbox" ${list.enabled ? 'checked' : ''} data-idx="${idx}">
          <span class="toggle-slider"></span>
        </label>
        ${!list.isBuiltIn ? `<button class="list-item-btn" data-idx="${idx}" title="Remove"><i data-lucide="x" width="14" height="14"></i></button>` : ''}
      </div>
    `;

    const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement;
    checkbox?.addEventListener('change', () => {
      lists[idx].enabled = checkbox.checked;
      settings.adBlockerFilterLists = lists;
      saveSettings();
    });

    if (!list.isBuiltIn) {
      item.querySelector('.list-item-btn')?.addEventListener('click', () => {
        lists.splice(idx, 1);
        settings.adBlockerFilterLists = lists;
        saveSettings();
        renderFilterLists();
      });
    }

    container.appendChild(item);
  });

  createIcons({ icons });
}

function renderAllowedSites() {
  const container = document.getElementById('adblocker-allowed-sites');
  if (!container) return;
  container.innerHTML = '';

  (settings.adBlockerAllowedSites || []).forEach((site, idx) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="list-item-content"><span class="list-item-text">${escapeHtml(site)}</span></div>
      <div class="list-item-actions">
        <button class="list-item-btn" title="Remove"><i data-lucide="x" width="14" height="14"></i></button>
      </div>
    `;
    item.querySelector('.list-item-btn')?.addEventListener('click', () => {
      settings.adBlockerAllowedSites.splice(idx, 1);
      saveSettings();
      renderAllowedSites();
    });
    container.appendChild(item);
  });

  createIcons({ icons });
}

// ---- Pop-up Settings ----
function initPopupSettings() {
  const radios = document.querySelectorAll(
    'input[name="popup-policy"]'
  ) as NodeListOf<HTMLInputElement>;
  const allowedContainer = document.getElementById('popup-allowed-container');
  const blockedContainer = document.getElementById('popup-blocked-container');

  // Set initial state
  radios.forEach((r) => {
    if (r.value === (settings.popupPolicy || 'block')) r.checked = true;
  });
  updatePopupContainerVisibility(settings.popupPolicy || 'block');

  radios.forEach((radio) => {
    radio.addEventListener('change', () => {
      settings.popupPolicy = radio.value as BrowserSettings['popupPolicy'];
      updatePopupContainerVisibility(radio.value);
      saveSettings();
      showToast('Pop-up policy updated');
    });
  });

  function updatePopupContainerVisibility(policy: string) {
    allowedContainer.hidden = policy !== 'block' && policy !== 'smart';
    blockedContainer.hidden = policy !== 'allow';
  }

  renderPopupAllowedSites();
  renderPopupBlockedSites();

  document.getElementById('add-popup-allowed-btn')?.addEventListener('click', () => {
    const input = document.getElementById('popup-allowed-input') as HTMLInputElement;
    const site = input.value.trim();
    if (!site) return;
    if (!settings.popupAllowedSites) settings.popupAllowedSites = [];
    if (settings.popupAllowedSites.indexOf(site) === -1) {
      settings.popupAllowedSites.push(site);
      saveSettings();
      input.value = '';
      renderPopupAllowedSites();
    }
  });

  document.getElementById('add-popup-blocked-btn')?.addEventListener('click', () => {
    const input = document.getElementById('popup-blocked-input') as HTMLInputElement;
    const site = input.value.trim();
    if (!site) return;
    if (!settings.popupBlockedSites) settings.popupBlockedSites = [];
    if (settings.popupBlockedSites.indexOf(site) === -1) {
      settings.popupBlockedSites.push(site);
      saveSettings();
      input.value = '';
      renderPopupBlockedSites();
    }
  });
}

function renderPopupAllowedSites() {
  const container = document.getElementById('popup-allowed-list');
  if (!container) return;
  container.innerHTML = '';

  (settings.popupAllowedSites || []).forEach((site, idx) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="list-item-content"><span class="list-item-text">${escapeHtml(site)}</span></div>
      <div class="list-item-actions">
        <button class="list-item-btn" title="Remove"><i data-lucide="x" width="14" height="14"></i></button>
      </div>
    `;
    item.querySelector('.list-item-btn')?.addEventListener('click', () => {
      settings.popupAllowedSites.splice(idx, 1);
      saveSettings();
      renderPopupAllowedSites();
    });
    container.appendChild(item);
  });

  createIcons({ icons });
}

function renderPopupBlockedSites() {
  const container = document.getElementById('popup-blocked-list');
  if (!container) return;
  container.innerHTML = '';

  (settings.popupBlockedSites || []).forEach((site, idx) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="list-item-content"><span class="list-item-text">${escapeHtml(site)}</span></div>
      <div class="list-item-actions">
        <button class="list-item-btn" title="Remove"><i data-lucide="x" width="14" height="14"></i></button>
      </div>
    `;
    item.querySelector('.list-item-btn')?.addEventListener('click', () => {
      settings.popupBlockedSites.splice(idx, 1);
      saveSettings();
      renderPopupBlockedSites();
    });
    container.appendChild(item);
  });

  createIcons({ icons });
}

// ---- Data Retention Settings ----
function initDataRetentionSettings() {
  const autoDeleteToggle = document.getElementById('auto-delete-toggle') as HTMLInputElement;
  const retentionSettings = document.getElementById('retention-settings');
  const clearHistoryCloseToggle = document.getElementById(
    'clear-history-close-toggle'
  ) as HTMLInputElement;
  const clearCacheCloseToggle = document.getElementById(
    'clear-cache-close-toggle'
  ) as HTMLInputElement;

  autoDeleteToggle.checked = settings.autoDeleteEnabled || false;
  retentionSettings.hidden = !autoDeleteToggle.checked;
  clearHistoryCloseToggle.checked = settings.clearHistoryOnClose || false;
  clearCacheCloseToggle.checked = settings.clearCacheOnClose || false;

  // Retention selectors
  setSelectValue('retention-history', settings.retentionBrowsingHistory || '30');
  setSelectValue('retention-downloads', settings.retentionDownloadHistory || '90');
  setSelectValue('retention-cookies', settings.retentionCookiesSiteData || '30');
  setSelectValue('retention-cache', settings.retentionCachedFiles || '30');
  setSelectValue('retention-autofill', settings.retentionAutofillData || 'never');

  autoDeleteToggle.addEventListener('change', () => {
    settings.autoDeleteEnabled = autoDeleteToggle.checked;
    retentionSettings.hidden = !autoDeleteToggle.checked;
    saveSettings();
  });

  clearHistoryCloseToggle.addEventListener('change', () => {
    settings.clearHistoryOnClose = clearHistoryCloseToggle.checked;
    saveSettings();
  });

  clearCacheCloseToggle.addEventListener('change', () => {
    settings.clearCacheOnClose = clearCacheCloseToggle.checked;
    saveSettings();
  });

  // Retention period selectors
  [
    'retention-history',
    'retention-downloads',
    'retention-cookies',
    'retention-cache',
    'retention-autofill',
  ].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => {
      const select = document.getElementById(id) as HTMLSelectElement;
      switch (id) {
        case 'retention-history':
          settings.retentionBrowsingHistory = select.value;
          break;
        case 'retention-downloads':
          settings.retentionDownloadHistory = select.value;
          break;
        case 'retention-cookies':
          settings.retentionCookiesSiteData = select.value;
          break;
        case 'retention-cache':
          settings.retentionCachedFiles = select.value;
          break;
        case 'retention-autofill':
          settings.retentionAutofillData = select.value;
          break;
      }
      saveSettings();
    });
  });

  // Clear data dialog
  const clearDataBtn = document.getElementById('clear-data-btn');
  const clearDataDialog = document.getElementById('clear-data-dialog');
  const clearDataCancel = document.getElementById('clear-data-cancel');
  const clearDataConfirm = document.getElementById('clear-data-confirm');

  clearDataBtn?.addEventListener('click', () => {
    clearDataDialog.hidden = false;
  });

  clearDataCancel?.addEventListener('click', () => {
    clearDataDialog.hidden = true;
  });

  clearDataDialog?.addEventListener('click', (e) => {
    if (e.target === clearDataDialog) clearDataDialog.hidden = true;
  });

  clearDataConfirm?.addEventListener('click', async () => {
    const options = {
      timeRange: (document.getElementById('clear-time-range') as HTMLSelectElement).value,
      browsingHistory: (document.getElementById('clear-history-cb') as HTMLInputElement).checked,
      downloadHistory: (document.getElementById('clear-downloads-cb') as HTMLInputElement).checked,
      cookiesSiteData: (document.getElementById('clear-cookies-cb') as HTMLInputElement).checked,
      cachedFiles: (document.getElementById('clear-cache-cb') as HTMLInputElement).checked,
      autofillData: (document.getElementById('clear-autofill-cb') as HTMLInputElement).checked,
      savedPasswords: (document.getElementById('clear-passwords-cb') as HTMLInputElement).checked,
      sitePermissions: (document.getElementById('clear-permissions-cb') as HTMLInputElement)
        .checked,
    };
    await (window as any).BrowserAPI.clearBrowsingData(options);
    clearDataDialog.hidden = true;
    showToast('Browsing data cleared');
    updateCookieCount();
  });
}

function setSelectValue(id: string, value: string) {
  const select = document.getElementById(id) as HTMLSelectElement;
  if (select) select.value = value;
}

// ---- User Agent Settings ----
function initUserAgentSettings() {
  const select = document.getElementById('user-agent-select') as HTMLSelectElement;
  const customContainer = document.getElementById('custom-ua-container');
  const customInput = document.getElementById('custom-ua-input') as HTMLInputElement;
  const preview = document.getElementById('ua-preview');

  // Set initial values
  const platform = (window as any).DataStoreAPI?.platform;
  const defaultPreset =
    platform === 'darwin' ? 'chrome-mac' : platform === 'linux' ? 'chrome-linux' : 'chrome-windows';
  select.value = settings.userAgentPreset || defaultPreset;
  customInput.value = settings.userAgentCustomValue || '';
  customContainer.hidden = select.value !== 'custom';
  updateUAPreview();

  select.addEventListener('change', () => {
    settings.userAgentPreset = select.value as BrowserSettings['userAgentPreset'];
    customContainer.hidden = select.value !== 'custom';
    updateUAPreview();
    saveSettings();
    showToast('User agent updated');
  });

  customInput.addEventListener('change', () => {
    settings.userAgentCustomValue = customInput.value;
    updateUAPreview();
    saveSettings();
    showToast('Custom user agent saved');
  });

  function updateUAPreview() {
    const preset = select.value;
    let ua: string;
    if (preset === 'custom') {
      ua = customInput.value || navigator.userAgent;
    } else {
      ua = USER_AGENT_PRESETS[preset]?.value || navigator.userAgent;
    }
    // HTML now has a separate "Current" label, so just set the UA string
    preview.textContent = ua;
  }
}

// ---- Network / Proxy Settings ----
function initNetworkSettings() {
  const radios = document.querySelectorAll(
    'input[name="proxy-mode"]'
  ) as NodeListOf<HTMLInputElement>;
  const manualForm = document.getElementById('manual-proxy-form');
  const pacForm = document.getElementById('pac-proxy-form');
  const bypassToggle = document.getElementById('bypass-internal-toggle') as HTMLInputElement;

  // Set initial values
  radios.forEach((r) => {
    if (r.value === settings.proxyMode) r.checked = true;
  });
  updateProxyFormVisibility(settings.proxyMode);

  (document.getElementById('proxy-http-host') as HTMLInputElement).value =
    settings.proxyHttpHost || '';
  (document.getElementById('proxy-http-port') as HTMLInputElement).value =
    settings.proxyHttpPort || '';
  (document.getElementById('proxy-https-host') as HTMLInputElement).value =
    settings.proxyHttpsHost || '';
  (document.getElementById('proxy-https-port') as HTMLInputElement).value =
    settings.proxyHttpsPort || '';
  (document.getElementById('proxy-socks-host') as HTMLInputElement).value =
    settings.proxySocksHost || '';
  (document.getElementById('proxy-socks-port') as HTMLInputElement).value =
    settings.proxySocksPort || '';
  (document.getElementById('proxy-socks-version') as HTMLSelectElement).value =
    settings.proxySocksVersion || '5';
  (document.getElementById('proxy-bypass') as HTMLInputElement).value =
    settings.proxyBypassList || '';
  (document.getElementById('proxy-pac-url') as HTMLInputElement).value = settings.proxyPacUrl || '';
  bypassToggle.checked = settings.bypassProxyForInternal !== false;

  radios.forEach((radio) => {
    radio.addEventListener('change', () => {
      settings.proxyMode = radio.value as BrowserSettings['proxyMode'];
      updateProxyFormVisibility(radio.value);
      saveSettings();
      showToast('Proxy settings updated');
    });
  });

  // Save proxy fields on change (debounced)
  const proxyFields = [
    'proxy-http-host',
    'proxy-http-port',
    'proxy-https-host',
    'proxy-https-port',
    'proxy-socks-host',
    'proxy-socks-port',
    'proxy-bypass',
    'proxy-pac-url',
  ];
  proxyFields.forEach((fieldId) => {
    const el = document.getElementById(fieldId) as HTMLInputElement;
    el?.addEventListener('change', () => {
      switch (fieldId) {
        case 'proxy-http-host':
          settings.proxyHttpHost = el.value;
          break;
        case 'proxy-http-port':
          settings.proxyHttpPort = el.value;
          break;
        case 'proxy-https-host':
          settings.proxyHttpsHost = el.value;
          break;
        case 'proxy-https-port':
          settings.proxyHttpsPort = el.value;
          break;
        case 'proxy-socks-host':
          settings.proxySocksHost = el.value;
          break;
        case 'proxy-socks-port':
          settings.proxySocksPort = el.value;
          break;
        case 'proxy-bypass':
          settings.proxyBypassList = el.value;
          break;
        case 'proxy-pac-url':
          settings.proxyPacUrl = el.value;
          break;
      }
      saveSettings();
    });
  });

  document.getElementById('proxy-socks-version')?.addEventListener('change', () => {
    settings.proxySocksVersion = (
      document.getElementById('proxy-socks-version') as HTMLSelectElement
    ).value;
    saveSettings();
  });

  bypassToggle.addEventListener('change', () => {
    settings.bypassProxyForInternal = bypassToggle.checked;
    saveSettings();
  });
}

function updateProxyFormVisibility(mode: string) {
  const manualForm = document.getElementById('manual-proxy-form');
  const pacForm = document.getElementById('pac-proxy-form');
  manualForm.hidden = mode !== 'manual';
  pacForm.hidden = mode !== 'pac';
}

// ---- Keyboard Shortcuts ----
function effectiveDefault(s: KeyboardShortcutAction): string {
  return (isMac && s.defaultShortcutMac) || s.defaultShortcut;
}

function initKeyboardShortcuts() {
  // Read-only list of the defaults. Rebinding lives in the renderer-side
  // settings model but isn't wired through the main-process accelerator
  // registry yet, so we don't show a Current Shortcut / Reset column.
  shortcuts = DEFAULT_KEYBOARD_SHORTCUTS.map((s) => ({
    ...s,
    currentShortcut: effectiveDefault(s),
  }));

  const filters = document.getElementById('shortcut-filters');
  if (filters) ChipRow.attach(filters);
  renderShortcutFilters();
  renderShortcutsTable();

  // Search filter
  document.getElementById('shortcut-search')?.addEventListener('input', () => {
    renderShortcutsTable();
  });
}

function renderShortcutFilters() {
  const container = document.getElementById('shortcut-filters');
  if (!container) return;
  container.innerHTML = '';

  // Distinct categories in the order they first appear in the defaults.
  const categories: string[] = [];
  for (const s of shortcuts) {
    if (!categories.includes(s.category)) categories.push(s.category);
  }

  const buildPill = (label: string, value: string, iconName: string) => {
    const pill = document.createElement('button');
    pill.className = 'chip';
    pill.dataset.filter = value;
    pill.innerHTML = `<i data-lucide="${iconName}" width="14" height="14"></i> ${label}`;
    const isActive = activeFilter === value;
    if (isActive) {
      pill.classList.add('active');
    }
    pill.addEventListener('click', () => {
      activeFilter = isActive ? 'all' : value;
      renderShortcutFilters();
      renderShortcutsTable();
    });
    container.appendChild(pill);
  };

  buildPill('All', 'all', 'layers');
  for (const cat of categories) {
    buildPill(cat, cat, SHORTCUT_CATEGORY_ICONS[cat] || 'square');
  }

  createIcons({ icons });
}

function renderShortcutsTable() {
  const tbody = document.getElementById('shortcuts-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const searchTerm = (
    (document.getElementById('shortcut-search') as HTMLInputElement)?.value || ''
  ).toLowerCase();

  const filtered = shortcuts.filter((s) => {
    if (activeFilter !== 'all' && s.category !== activeFilter) return false;
    if (
      searchTerm &&
      s.label.toLowerCase().indexOf(searchTerm) === -1 &&
      s.currentShortcut.toLowerCase().indexOf(searchTerm) === -1
    )
      return false;
    return true;
  });

  filtered.forEach((shortcut) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${shortcut.label}</td>
      <td><span class="shortcut-category-badge">${shortcut.category}</span></td>
      <td>${formatShortcutDisplay(effectiveDefault(shortcut))}</td>
    `;
    tbody.appendChild(tr);
  });

  createIcons({ icons });
}

// Render a single shortcut key. On macOS modifiers collapse to their
// glyphs (⌘ ⇧ ⌥ ⌃); on Windows/Linux they stay as text ('Ctrl', 'Shift', …).
function formatShortcutKey(part: string): string {
  if (part === 'mod') return isMac ? '⌘' : 'Ctrl';
  if (!isMac) return part;
  switch (part) {
    case 'Cmd':
      return '⌘';
    case 'Shift':
      return '⇧';
    case 'Alt':
    case 'Opt':
    case 'Option':
      return '⌥';
    case 'Ctrl':
      return '⌃';
    default:
      return part;
  }
}

// macOS lists modifiers in a fixed order — ⌃ ⌥ ⇧ ⌘, then the key
// (⇧⌘T, ⌥⌘I). Display only: the stored combo keeps its own order.
const MAC_MODIFIER_RANK = new Map<string, number>([
  ['Ctrl', 0],
  ['Alt', 1],
  ['Opt', 1],
  ['Option', 1],
  ['Shift', 2],
  ['mod', 3],
  ['Cmd', 3],
]);

function orderShortcutParts(parts: string[]): string[] {
  if (!isMac) return parts;
  const rank = (part: string) => MAC_MODIFIER_RANK.get(part) ?? 4;
  return parts
    .map((part, index) => ({ part, index }))
    .sort((a, b) => rank(a.part) - rank(b.part) || a.index - b.index)
    .map(({ part }) => part);
}

function formatShortcutDisplay(combo: string): string {
  if (!combo) return '<span class="shortcut-none">None</span>';
  // One keycap per key, in a row that spaces them (DESIGN.md §5.3).
  const keycaps = orderShortcutParts(combo.split('+'))
    .map((part) => `<span class="keycap">${formatShortcutKey(part)}</span>`)
    .join('');
  return `<span class="shortcut-keys">${keycaps}</span>`;
}

// ---- Permissions Settings ----
const PERMISSION_INFO: Record<string, { label: string; icon: string }> = {
  media: { label: 'Camera/microphone', icon: 'camera' },
  geolocation: { label: 'Location', icon: 'map-pin' },
  notifications: { label: 'Notifications', icon: 'bell' },
  midi: { label: 'MIDI devices', icon: 'music' },
  midiSysex: { label: 'MIDI system exclusive', icon: 'music' },
  'display-capture': { label: 'Screen sharing', icon: 'monitor' },
  'clipboard-read': { label: 'Clipboard', icon: 'clipboard' },
  'idle-detection': { label: 'Idle detection', icon: 'moon' },
  openExternal: { label: 'External applications', icon: 'app-window' },
  pointerLock: { label: 'Pointer lock', icon: 'mouse-pointer' },
  'persistent-storage': { label: 'Persistent storage', icon: 'database' },
  'storage-access': { label: 'Storage access', icon: 'hard-drive' },
  'top-level-storage-access': { label: 'Top-level storage access', icon: 'hard-drive' },
  fileSystem: { label: 'File system', icon: 'folder' },
  'window-management': { label: 'Window management', icon: 'app-window' },
  'local-fonts': { label: 'Local fonts', icon: 'type' },
  'screen-wake-lock': { label: 'Screen wake lock', icon: 'monitor' },
  'speaker-selection': { label: 'Speaker selection', icon: 'speaker' },
  keyboardLock: { label: 'Keyboard lock', icon: 'keyboard' },
  usb: { label: 'USB devices', icon: 'usb' },
  serial: { label: 'Serial ports', icon: 'usb' },
  bluetooth: { label: 'Bluetooth devices', icon: 'bluetooth' },
  hid: { label: 'HID devices', icon: 'keyboard' },
};

function getPermLabel(permissionType: string): string {
  return PERMISSION_INFO[permissionType]?.label || permissionType;
}

function getPermIcon(permissionType: string): string {
  return PERMISSION_INFO[permissionType]?.icon || 'shield-alert';
}

interface PermissionRecord {
  id: string;
  origin: string;
  permissionType: string;
  decision: string;
  createdAt: string;
  lastAccessedAt: string;
  faviconUrl?: string | null;
}

let permissionsSearchTimeout: ReturnType<typeof setTimeout> | null = null;

async function initPermissionsSettings() {
  const searchInput = document.getElementById('permissions-search') as HTMLInputElement;

  const refresh = () => loadAndRenderPermissions(searchInput?.value.trim() || '');

  await refresh();

  searchInput?.addEventListener('input', () => {
    if (permissionsSearchTimeout) clearTimeout(permissionsSearchTimeout);
    permissionsSearchTimeout = setTimeout(refresh, 300);
  });

  document.getElementById('refresh-permissions-btn')?.addEventListener('click', () => {
    refresh();
    showToast('Permissions refreshed');
  });

  document.getElementById('clear-all-permissions-btn')?.addEventListener('click', async (event) => {
    // A double-click on the last site's Remove All, or the last row's ×,
    // lands its second click here once that site or row has gone.
    if (event.detail > 1) return;
    if (!confirm('Remove all site permissions? Sites will need to request permissions again.'))
      return;
    await (window as any).BrowserAPI.clearAllPermissions();
    showToast('All permissions cleared');
    refresh();
  });

  document.addEventListener('settings-section-activated', (e) => {
    const detail = (e as CustomEvent).detail;
    if (detail?.sectionId === 'permissions') {
      refresh();
    }
  });

  window.addEventListener('focus', refresh);
}

async function loadAndRenderPermissions(searchTerm?: string) {
  try {
    const api = (window as any).BrowserAPI;
    if (!api || typeof api.fetchPermissions !== 'function') {
      console.error('[permissions] BrowserAPI.fetchPermissions is unavailable', { hasApi: !!api });
      renderPermissions([]);
      return;
    }
    // Fetch everything and filter here, so a search matches the label a row
    // shows ("Pointer lock") as well as the stored type ("pointerLock").
    const permissions = await api.fetchPermissions('');
    const all: PermissionRecord[] = Array.isArray(permissions) ? permissions : [];
    const term = (searchTerm || '').toLowerCase();
    const matches = term
      ? all.filter((p) =>
          [p.origin, p.permissionType, getPermLabel(p.permissionType)].some((value) =>
            (value || '').toLowerCase().includes(term)
          )
        )
      : all;
    console.log('[permissions] fetched', {
      count: matches.length,
      searchTerm,
      sample: matches[0],
    });
    renderPermissions(matches, term !== '');
  } catch (err) {
    console.error('[permissions] fetch failed', err);
    renderPermissions([]);
  }
}

function renderPermissions(permissions: PermissionRecord[], isFiltered = false) {
  const container = document.getElementById('permissions-list')!;
  const emptyState = document.getElementById('permissions-empty')!;
  const footer = document.getElementById('permissions-footer')!;

  container.innerHTML = '';

  if (permissions.length === 0) {
    emptyState.hidden = false;
    footer.hidden = true;
    createIcons({ icons });
    return;
  }

  emptyState.hidden = true;
  footer.hidden = false;

  // Group by origin
  const grouped = new Map<string, PermissionRecord[]>();
  for (const perm of permissions) {
    const list = grouped.get(perm.origin) || [];
    list.push(perm);
    grouped.set(perm.origin, list);
  }

  for (const [origin, perms] of grouped) {
    const group = document.createElement('div');
    group.className = 'permission-origin-group';

    // Header
    const header = document.createElement('div');
    header.className = 'permission-origin-header';
    const favicon = perms[0].faviconUrl;
    const faviconHtml = favicon
      ? `<img class="permission-origin-favicon" src="${escapeHtml(favicon)}" alt="">`
      : FaviconTile.html(origin);
    header.innerHTML = `
      <span class="permission-origin-title">
        ${faviconHtml}
        <span class="permission-origin-name">${escapeHtml(origin)}</span>
      </span>
      <span class="permission-origin-actions">
        <button class="btn btn-sm btn-raised permission-remove-all-btn"><i data-lucide="trash-2" width="14" height="14"></i> Remove All</button>
      </span>
    `;
    // A favicon that fails to load falls back to the favicon fallback tile.
    FaviconTile.attachFallback(header.querySelector('img.permission-origin-favicon'), origin);
    const removeAllButton = header.querySelector('.permission-remove-all-btn') as HTMLButtonElement;
    removeAllButton.addEventListener('click', async (event) => {
      // A double-click's second click lands on whatever slid under the
      // pointer: the next site's button.
      if (event.detail > 1) return;
      removeAllButton.disabled = true;
      // While a search filters the list, remove only the rows it shows: the
      // site can have other decisions that aren't on screen. (A row's × can
      // still be at work: go by the rows as they are now.)
      const rows = perms.slice();
      if (isFiltered) {
        for (const perm of rows) {
          await window.BrowserAPI.removePermission(perm.id);
        }
      } else {
        await (window as any).BrowserAPI.removeAllPermissionsForOrigin(origin);
      }
      group.remove();
      const removed = !isFiltered
        ? 'Permissions'
        : rows.length === 1
          ? getPermLabel(rows[0].permissionType)
          : `${rows.length} permissions`;
      showToast(`${removed} removed for ${origin}`);
      if (container.children.length === 0) {
        emptyState.hidden = false;
        footer.hidden = true;
        createIcons({ icons });
      }
    });
    group.appendChild(header);

    // Permission entries
    for (const perm of perms) {
      const entry = document.createElement('div');
      entry.className = 'permission-entry';

      const iconName = getPermIcon(perm.permissionType);
      const label = getPermLabel(perm.permissionType);
      const isAllowed = perm.decision === 'allowed_persistent';

      entry.innerHTML = `
        <i data-lucide="${iconName}" class="permission-entry-icon" width="16" height="16"></i>
        <span class="permission-entry-label">${escapeHtml(label)}</span>
        <span class="permission-entry-decision">
          <select class="form-select-sm permission-decision-select">
            <option value="allowed_persistent" ${isAllowed ? 'selected' : ''}>Allow</option>
            <option value="denied_persistent" ${!isAllowed ? 'selected' : ''}>Deny</option>
          </select>
        </span>
        <button class="permission-entry-remove" title="Remove permission"><i data-lucide="x" width="14" height="14"></i></button>
      `;

      const select = entry.querySelector('.permission-decision-select') as HTMLSelectElement;
      select.addEventListener('change', async () => {
        await (window as any).BrowserAPI.updatePermissionDecision(perm.id, select.value);
        showToast(
          `${label} ${select.value === 'allowed_persistent' ? 'allowed' : 'denied'} for ${origin}`
        );
      });

      const removeButton = entry.querySelector('.permission-entry-remove') as HTMLButtonElement;
      removeButton.addEventListener('click', async (event) => {
        // Likewise the next row's ×.
        if (event.detail > 1) return;
        removeButton.disabled = true;
        // The site's Remove All acts on (and counts) only the rows left.
        const index = perms.indexOf(perm);
        if (index !== -1) perms.splice(index, 1);
        await (window as any).BrowserAPI.removePermission(perm.id);
        entry.remove();
        showToast(`${label} permission removed`);
        if (group.querySelectorAll('.permission-entry').length === 0) {
          group.remove();
          if (container.children.length === 0) {
            emptyState.hidden = false;
            footer.hidden = true;
            createIcons({ icons });
          }
        }
      });

      group.appendChild(entry);
    }

    container.appendChild(group);
  }

  createIcons({ icons });
}

function escapeHtml(str: string): string {
  const div = document.createElement('div');
  div.textContent = str;
  // innerHTML leaves quotes alone: escape them so the result is also safe
  // inside a quoted attribute (title="…", src="…").
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

createIcons({ icons });

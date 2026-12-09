import { HtmlUtils } from '../../../renderer/common/html-utils';
import './index.css';

import { createIcons, icons } from 'lucide';
import { FormatUtils } from '../../../renderer/common/format-utils';
import { ChipRow } from '../../../renderer/common/chip-row';
import { DownloadRecord } from '../../../types/download-record';
import {
  getStorageBucket,
  getStorageBucketLabel,
  getDisplayTypeFromExtension,
  getFileIcon,
} from '../../../renderer/common/file-type-utils';
createIcons({ icons });

// ---------------------------------------------------------------------------
// Constants & state
// ---------------------------------------------------------------------------

const PAGE_SIZE = 50;

// Lucide icon name per display type — used in the toolbar type-filter pills
// (replaces the count badge so the pills read at a glance without numbers)
// and in each row's type badge (badges are always icon + label).
const TYPE_ICONS: Record<string, string> = {
  document: 'file-text',
  spreadsheet: 'file-spreadsheet',
  presentation: 'presentation',
  ebook: 'book-open',
  image: 'image',
  video: 'video',
  installer: 'package',
  archive: 'file-archive',
  audio: 'music',
  code: 'code',
  font: 'type',
  other: 'file',
};
let currentOffset = 0;
let isLoading = false;
let hasMore = true;
let currentSearchTerm = '';
let selectedTypeFilter = 'all';
let selectedItemId: string | null = null;
let allLoadedItems: DownloadRecord[] = [];

// Downloads running in this session (or paused in it), keyed by their record
// id, which is also each row's data-record-id. Never key them by file name:
// two downloads can carry the same one (a file downloaded again after the
// first was moved away, or two started at once), and then one row's progress,
// pause and cancel would land on the other.
interface ActiveDownload {
  // Main's id for the live download, for pause / resume / cancel.
  downloadId: string;
  receivedBytes: number;
  totalBytes: number;
  state: string;
}
const activeDownloads: Map<string, ActiveDownload> = new Map();

const getDisplayType = (item: DownloadRecord): string => {
  return getDisplayTypeFromExtension(item.fileExtension);
};

const escapeHtml = (str: string): string => {
  const div = document.createElement('div');
  div.textContent = str;
  // innerHTML leaves quotes alone: escape them so the result is also safe
  // inside a quoted attribute (title="…", src="…").
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------

const downloadsPage = document.getElementById('downloads-page') as HTMLElement;
const downloadsListElement = document.getElementById('downloads-list') as HTMLElement;
const searchInput = document.getElementById('search-input') as HTMLInputElement;
const typeFiltersContainer = document.getElementById('type-filters') as HTMLElement;
ChipRow.attach(typeFiltersContainer);
const storageBar = document.getElementById('storage-bar') as HTMLElement;
const storageLegend = document.getElementById('storage-legend') as HTMLElement;
const storageMeta = document.getElementById('storage-meta') as HTMLElement;
const noDownloads = document.getElementById('no-downloads') as HTMLElement;
const deleteAllBtn = document.getElementById('delete-all') as HTMLElement;

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', async () => {
  // Seed activeDownloads with any downloads already in progress
  const inProgress = await window.BrowserAPI.fetchActiveDownloads();
  for (const d of inProgress) {
    activeDownloads.set(d.dbRecordId, {
      downloadId: d.downloadId,
      receivedBytes: d.receivedBytes,
      totalBytes: d.totalBytes,
      state: d.state,
    });
  }

  loadDownloadsPage();

  // Fade in
  setTimeout(() => downloadsPage.classList.add('loaded'), 80);

  // Clear all
  deleteAllBtn.addEventListener('click', async () => {
    await window.BrowserAPI.removeAllDownloads(window.BrowserAPI.appWindowId);
    downloadsListElement.innerHTML = '';
    allLoadedItems = [];
    selectedItemId = null;
    noDownloads.hidden = false;
    deleteAllBtn.hidden = true;
    updateStorageGauge();
    renderTypeFilters();
  });

  // Search with debounce
  const debouncedSearchHandler = HtmlUtils.debounce(() => {
    resetAndReload();
  }, 300);
  searchInput.addEventListener('input', debouncedSearchHandler);

  // Infinite scroll via page scroll
  window.addEventListener('scroll', () => {
    if (isLoading || !hasMore) return;
    const scrollTop = window.scrollY || document.documentElement.scrollTop;
    const scrollHeight = document.documentElement.scrollHeight;
    const clientHeight = window.innerHeight;
    if (scrollTop + clientHeight >= scrollHeight - 100) {
      loadDownloadsPage();
    }
  });

  // ---- Download lifecycle events ----

  window.BrowserAPI.onDownloadStarted((data) => {
    activeDownloads.set(data.dbRecordId, {
      downloadId: data.downloadId,
      receivedBytes: 0,
      totalBytes: data.totalBytes,
      state: 'progressing',
    });
    resetAndReload();
  });

  window.BrowserAPI.onDownloadProgress((data) => {
    const info = activeDownloads.get(data.dbRecordId);
    if (info) {
      info.receivedBytes = data.receivedBytes;
      info.totalBytes = data.totalBytes;
    } else {
      // Started before this page was listening: its row may be drawn
      // finished, and updateRowProgress draws it running.
      activeDownloads.set(data.dbRecordId, {
        downloadId: data.downloadId,
        receivedBytes: data.receivedBytes,
        totalBytes: data.totalBytes,
        state: 'progressing',
      });
    }
    updateRowProgress(data.dbRecordId);
  });

  window.BrowserAPI.onDownloadCompleted((data) => {
    const info = activeDownloads.get(data.dbRecordId);
    activeDownloads.delete(data.dbRecordId);
    if (data.state === 'cancelled') {
      // A cancelled download leaves the list, as it does on the next load.
      const item = findItem(data.dbRecordId);
      if (item) removeItemFromList(item);
      return;
    }
    // Draw the row finished: host · path, its size, no bar. Like the main
    // process, fill in a size the server never sent from the bytes received.
    const item = findItem(data.dbRecordId);
    if (item && data.state === 'completed') {
      item.status = 'completed';
      if (!item.fileSize && info) item.fileSize = info.receivedBytes;
    }
    rebuildRow(data.dbRecordId);
  });

  // Pause and resume reach every window, private or not: act only on a
  // download this page already tracks.
  window.BrowserAPI.onDownloadPaused((data) => {
    const info = activeDownloads.get(data.dbRecordId);
    if (!info) return;
    info.state = 'paused';
    setRowPaused(data.dbRecordId, true);
  });

  window.BrowserAPI.onDownloadResumed((data) => {
    const info = activeDownloads.get(data.dbRecordId);
    if (!info) return;
    info.state = 'progressing';
    setRowPaused(data.dbRecordId, false);
  });
});

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

const resetAndReload = () => {
  currentOffset = 0;
  hasMore = true;
  allLoadedItems = [];
  selectedItemId = null;
  downloadsListElement.innerHTML = '';
  loadDownloadsPage();
};

const loadDownloadsPage = async (): Promise<void> => {
  if (isLoading || !hasMore) return;
  isLoading = true;
  currentSearchTerm = searchInput.value || '';

  showLoadingIndicator();

  const downloadData: Array<DownloadRecord> = await window.BrowserAPI.fetchDownloads(
    window.BrowserAPI.appWindowId,
    currentSearchTerm,
    PAGE_SIZE,
    currentOffset
  );

  removeLoadingIndicator();

  if (downloadData.length < PAGE_SIZE) {
    hasMore = false;
  }

  if (currentOffset === 0 && downloadData.length === 0) {
    noDownloads.hidden = false;
    deleteAllBtn.hidden = true;
    isLoading = false;
    updateStorageGauge();
    renderTypeFilters();
    return;
  } else {
    noDownloads.hidden = true;
    deleteAllBtn.hidden = false;
  }

  allLoadedItems = allLoadedItems.concat(downloadData);
  currentOffset += downloadData.length;

  // Re-render the full list each load so day-group headers stay accurate.
  rerenderList();
  updateStorageGauge();
  renderTypeFilters();
  isLoading = false;
};

// Group all loaded items by day and render headers + rows in order.
const rerenderList = (): void => {
  downloadsListElement.innerHTML = '';
  if (allLoadedItems.length === 0) return;
  const groups = groupByDay(allLoadedItems);
  for (const g of groups) {
    downloadsListElement.appendChild(renderDayHeader(g));
    appendDownloadItems(g.items);
  }
};

interface DayLabel {
  // "Today" / "Yesterday", or '' for older days.
  relative: string;
  // e.g. "Friday, November 13".
  absolute: string;
}

interface DayGroup {
  dateKey: string;
  label: DayLabel;
  items: DownloadRecord[];
}

const groupByDay = (items: DownloadRecord[]): DayGroup[] => {
  const byDay = new Map<string, DownloadRecord[]>();
  for (const item of items) {
    const d = new Date(item.createdDate);
    const key = d.toDateString();
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key)!.push(item);
  }
  const groups: DayGroup[] = [];
  for (const [key, list] of byDay) {
    list.sort((a, b) => new Date(b.createdDate).getTime() - new Date(a.createdDate).getTime());
    const d = new Date(list[0].createdDate);
    groups.push({ dateKey: key, label: formatDayLabel(d), items: list });
  }
  // Reverse-chronological by most recent item in each group.
  groups.sort((a, b) => {
    const ad = new Date(a.items[0].createdDate).getTime();
    const bd = new Date(b.items[0].createdDate).getTime();
    return bd - ad;
  });
  return groups;
};

const formatDayLabel = (date: Date): DayLabel => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diff = Math.floor((today.getTime() - target.getTime()) / 86400000);
  const absolute = date.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  if (diff === 0) return { relative: 'Today', absolute };
  if (diff === 1) return { relative: 'Yesterday', absolute };
  return { relative: '', absolute };
};

const renderDayHeader = (group: DayGroup): HTMLElement => {
  const header = document.createElement('div');
  header.className = 'list-group-header';
  const fileWord = group.items.length === 1 ? 'file' : 'files';
  const totalBytes = group.items.reduce((a, b) => a + (b.fileSize || 0), 0);
  const sizeStr = totalBytes > 0 ? ` · ${FormatUtils.formatFileSize(totalBytes)}` : '';
  // "Today · Friday, November 13": the relative day is the heading and the
  // date after it is secondary text (DESIGN.md §4.2). Older days show the
  // date alone as the heading.
  const { relative, absolute } = group.label;
  const labelHtml = relative
    ? `<span class="list-group-title">${relative}</span> <span class="list-group-date">· ${absolute}</span>`
    : `<span class="list-group-title">${absolute}</span>`;
  header.innerHTML = `
    ${labelHtml}
    <span class="list-group-sub">${group.items.length} ${fileWord}${sizeStr}</span>
  `;
  return header;
};

// ---------------------------------------------------------------------------
// Type filter pills
// ---------------------------------------------------------------------------

const renderTypeFilters = (): void => {
  const typeCounts: Record<string, number> = {};
  allLoadedItems.forEach((d) => {
    const displayType = getDisplayType(d);
    typeCounts[displayType] = (typeCounts[displayType] || 0) + 1;
  });

  const types = Object.keys(typeCounts).sort();
  typeFiltersContainer.innerHTML = '';

  // "All" chip — selection style when active, neutral fill otherwise.
  const allPill = document.createElement('button');
  allPill.className = 'chip';
  allPill.dataset.type = 'all';
  allPill.innerHTML = `<i data-lucide="layers" width="14" height="14"></i> All`;
  if (selectedTypeFilter === 'all') {
    allPill.classList.add('selected');
  }
  allPill.addEventListener('click', () => {
    selectedTypeFilter = 'all';
    applyTypeFilter();
    renderTypeFilters();
  });
  typeFiltersContainer.appendChild(allPill);

  types.forEach((type) => {
    const pill = document.createElement('button');
    pill.className = 'chip';
    pill.dataset.type = type;
    const iconName = TYPE_ICONS[type] || TYPE_ICONS.other;
    pill.innerHTML = `<i data-lucide="${iconName}" width="14" height="14"></i> ${type}`;
    // Neutral at rest; selection style (accent-soft + accent icon) when chosen.
    // Categories are named, not coloured — no per-type hue here.
    if (selectedTypeFilter === type) {
      pill.classList.add('selected');
    }
    pill.addEventListener('click', () => {
      selectedTypeFilter = type;
      applyTypeFilter();
      renderTypeFilters();
    });
    typeFiltersContainer.appendChild(pill);
  });

  // Hydrate the lucide placeholders that were just inserted.
  createIcons({ icons });
};

// Rows, detail panels and day headers are shown and hidden with the `hidden`
// attribute, not inline styles.
const applyTypeFilter = (): void => {
  const rows = downloadsListElement.querySelectorAll('.download-item-wrapper');
  rows.forEach((wrapper) => {
    const el = wrapper as HTMLElement;
    const fileType = el.dataset.fileType;
    el.hidden = !(selectedTypeFilter === 'all' || fileType === selectedTypeFilter);
  });

  // Hide/show detail panels based on filter
  const details = downloadsListElement.querySelectorAll('.detail-panel');
  details.forEach((panel) => {
    const el = panel as HTMLElement;
    const fileType = el.dataset.fileType;
    el.hidden = !(selectedTypeFilter === 'all' || fileType === selectedTypeFilter);
  });

  // Hide day-group headers that no longer have any visible rows under
  // them — otherwise filtering by category leaves orphaned date labels.
  const children = Array.from(downloadsListElement.children) as HTMLElement[];
  let currentHeader: HTMLElement | null = null;
  let currentHeaderHasVisible = false;
  const finalizeHeader = () => {
    if (currentHeader) {
      currentHeader.hidden = !currentHeaderHasVisible;
    }
  };
  for (const child of children) {
    if (child.classList.contains('list-group-header')) {
      finalizeHeader();
      currentHeader = child;
      currentHeaderHasVisible = false;
    } else if (child.classList.contains('download-item-wrapper') && !child.hidden) {
      currentHeaderHasVisible = true;
    }
  }
  finalizeHeader();

  // Check if any visible
  const anyVisible = downloadsListElement.querySelector('.download-item-wrapper:not([hidden])');
  noDownloads.hidden = anyVisible !== null;
};

// ---------------------------------------------------------------------------
// Storage gauge
// ---------------------------------------------------------------------------

const updateStorageGauge = (): void => {
  // The bar and legend show the six storage groups (video and audio
  // together, spreadsheets with documents, code with other), one hue each;
  // the filter chips keep the finer file types.
  const byGroup: Record<string, number> = {};
  allLoadedItems.forEach((d) => {
    const group = getStorageBucket(getDisplayType(d));
    byGroup[group] = (byGroup[group] || 0) + d.fileSize;
  });

  const total = Object.values(byGroup).reduce((a, b) => a + b, 0);
  const sortedGroups = Object.entries(byGroup).sort((a, b) => b[1] - a[1]);
  const pausedCount = allLoadedItems.filter(
    (d) => d.status === 'paused' || activeDownloads.get(d.id)?.state === 'paused'
  ).length;
  const fileWord = allLoadedItems.length === 1 ? 'file' : 'files';

  // Each group is drawn in its storage hue (a .storage-hue-* class). The six
  // hues are the only colour on this page, and only on the bar + legend
  // (DESIGN.md §3.4).
  const hueClass = (group: string): string => `storage-hue-${group}`;

  // Panel header meta — "3.5 GB used · 22 files · 1 paused".
  const totalStr = FormatUtils.formatFileSize(total) || '0 B';
  const metaParts = [
    `<span><strong>${totalStr}</strong>used</span>`,
    `<span><strong>${allLoadedItems.length}</strong>${fileWord}</span>`,
  ];
  if (pausedCount > 0) {
    metaParts.push(`<span><strong>${pausedCount}</strong>paused</span>`);
  }
  storageMeta.innerHTML = metaParts.join('');

  // Bar segments — one per group, in its storage hue. The width is the
  // group's share of the total.
  storageBar.innerHTML = '';
  sortedGroups.forEach(([group, size]) => {
    const segment = document.createElement('div');
    segment.className = `storage-bar-segment ${hueClass(group)}`;
    segment.style.width = total > 0 ? `${(size / total) * 100}%` : '0%';
    storageBar.appendChild(segment);
  });

  // Legend — hue swatch + group name + size.
  storageLegend.innerHTML = '';
  sortedGroups.forEach(([group, size]) => {
    const item = document.createElement('div');
    item.className = 'storage-legend-item';
    item.innerHTML = `
      <div class="storage-legend-dot ${hueClass(group)}"></div>
      <span class="storage-legend-text">
        <strong>${escapeHtml(getStorageBucketLabel(group))}</strong>
        <span class="size">${FormatUtils.formatFileSize(size)}</span>
      </span>
    `;
    storageLegend.appendChild(item);
  });
};

// ---------------------------------------------------------------------------
// Download items rendering
// ---------------------------------------------------------------------------

// A download that is running or paused: its bytes so far and its total (0
// when the server didn't send one). A download running in this session has
// live numbers; one paused in an earlier session has what the database kept.
interface LiveProgress {
  receivedBytes: number;
  totalBytes: number;
  paused: boolean;
}

const getLiveProgress = (item: DownloadRecord): LiveProgress | null => {
  const info = activeDownloads.get(item.id);
  if (info) {
    return {
      receivedBytes: info.receivedBytes,
      totalBytes: info.totalBytes,
      paused: info.state === 'paused',
    };
  }
  if (item.status === 'paused') {
    return { receivedBytes: item.receivedBytes, totalBytes: item.fileSize, paused: true };
  }
  return null;
};

// Rounded down, so 100% only shows once every byte is in.
const progressPercent = ({ receivedBytes, totalBytes }: LiveProgress): number =>
  totalBytes > 0 ? Math.min(100, Math.floor((receivedBytes / totalBytes) * 100)) : 0;

// formatFileSize gives '' for nothing; the readout says "0 B".
const formatBytes = (bytes: number): string => FormatUtils.formatFileSize(bytes) || '0 B';

// The head of a running or paused row's meta line: "45% · 2.6 GB of 5.7 GB",
// "Paused · 20.1 MB of 2.8 GB", or only the bytes so far when the total is
// unknown. It lives in the name column, so its changing width never moves
// the badge and size columns every row shares (DESIGN.md §4.2).
const formatProgressReadout = (live: LiveProgress): string => {
  const { receivedBytes, totalBytes, paused } = live;
  let amount = '';
  if (totalBytes > 0) {
    amount = `${formatBytes(receivedBytes)} of ${formatBytes(totalBytes)}`;
  } else if (receivedBytes > 0) {
    amount = formatBytes(receivedBytes);
  }
  let lead = '';
  if (paused) lead = 'Paused';
  else if (totalBytes > 0) lead = `${progressPercent(live)}%`;
  return [lead, amount].filter(Boolean).join(' · ') || 'Starting…';
};

// The fill's width; an unknown total gets the sliding 30% bar instead.
const progressBarWidth = (live: LiveProgress): string =>
  live.totalBytes > 0 ? `${progressPercent(live)}%` : '30%';

const pauseResumeIconHtml = (paused: boolean): string =>
  `<i data-lucide="${paused ? 'play' : 'pause'}" width="14" height="14"></i>`;

// Rows and records are found by record id: file names can repeat.
const findRow = (recordId: string): HTMLElement | null =>
  downloadsListElement.querySelector(`.download-item[data-record-id="${CSS.escape(recordId)}"]`);

const findItem = (recordId: string): DownloadRecord | undefined =>
  allLoadedItems.find((d) => d.id === recordId);

// Takes a record's row out of the list and out of the counts: after Remove,
// and when its download is cancelled.
const removeItemFromList = (item: DownloadRecord): void => {
  if (selectedItemId === item.id) selectedItemId = null;
  findRow(item.id)?.closest('.download-item-wrapper')?.remove();
  const index = allLoadedItems.indexOf(item);
  if (index !== -1) allLoadedItems.splice(index, 1);
  if (allLoadedItems.length === 0) {
    noDownloads.hidden = false;
    deleteAllBtn.hidden = true;
  }
  updateStorageGauge();
  renderTypeFilters();
};

// One row and the wrapper its detail panel opens in. A running or paused
// download keeps every column a finished one has: the badge, and the size
// column holding the file's total size. Only the meta line changes, to the
// progress readout and the host, and a progress bar sits on a second line.
const buildDownloadRow = (item: DownloadRecord): HTMLElement => {
  const displayType = getDisplayType(item);
  const live = getLiveProgress(item);
  const isActive = activeDownloads.has(item.id);

  const wrapper = document.createElement('div');
  wrapper.className = 'download-item-wrapper';
  wrapper.dataset.fileType = displayType;
  wrapper.dataset.recordId = item.id;

  const downloadItem = document.createElement('div');
  downloadItem.className = 'list-row download-item';
  downloadItem.dataset.recordId = item.id;
  if (live) {
    downloadItem.classList.add('downloading');
    if (live.paused) downloadItem.classList.add('paused');
  }

  const iconName = getFileIcon(item.fileExtension);
  const sourceHost = extractHostname(item.url);
  const sizeText = FormatUtils.formatFileSize(live ? live.totalBytes : item.fileSize);

  // Meta line: "readout · host" while the file downloads, "host · path"
  // once it's done.
  const metaParts: string[] = [];
  if (live) {
    metaParts.push(
      `<span class="download-readout">${escapeHtml(formatProgressReadout(live))}</span>`
    );
  }
  if (sourceHost) metaParts.push(`<span class="meta-host">${escapeHtml(sourceHost)}</span>`);
  if (!live && item.fileLocation) {
    metaParts.push(`<span class="meta-path">${escapeHtml(item.fileLocation)}</span>`);
  }

  // Action buttons. A running download has one pause/resume button, which
  // asks activeDownloads which it is when clicked.
  let actionsHtml = '';
  if (isActive && live) {
    actionsHtml = `
      <button class="list-row-action pause-resume-btn" title="${live.paused ? 'Resume' : 'Pause'}">
        ${pauseResumeIconHtml(live.paused)}
      </button>
      <button class="list-row-action cancel-btn" title="Cancel">
        <i data-lucide="x" width="14" height="14"></i>
      </button>`;
  } else if (live) {
    actionsHtml = `
      <button class="list-row-action resume-db-btn" data-record-id="${item.id}" title="Resume">
        <i data-lucide="play" width="14" height="14"></i>
      </button>
      <button class="list-row-action remove-btn delete-button" title="Remove">
        <i data-lucide="x" width="14" height="14"></i>
      </button>`;
  } else {
    actionsHtml = `
      <button class="list-row-action remove-btn delete-button" title="Remove">
        <i data-lucide="x" width="14" height="14"></i>
      </button>`;
  }

  // Progress bar — .download-progress is a second grid row under the 54 px
  // row (CSS). The fill colour comes from CSS (accent, grey on a .paused
  // row); only its width is set here.
  let progressHtml = '';
  if (live) {
    const indeterminateClass = live.totalBytes > 0 ? '' : ' indeterminate';
    progressHtml = `
      <div class="download-progress${indeterminateClass}">
        <div class="download-progress-bar">
          <div class="download-progress-fill" style="width: ${progressBarWidth(live)}"></div>
        </div>
      </div>`;
  }

  downloadItem.innerHTML = `
    <span class="list-row-lead">${FormatUtils.formatTime(item.createdDate)}</span>
    <span class="list-row-well">
      <i data-lucide="${iconName}" width="16" height="16"></i>
    </span>
    <div class="list-row-content">
      <span class="list-row-title" title="${escapeHtml(item.fileName)}">${escapeHtml(item.fileName)}</span>
      <div class="list-row-meta download-meta">${metaParts.join('<span class="dot">·</span>')}</div>
    </div>
    <span class="badge"><i data-lucide="${TYPE_ICONS[displayType] || TYPE_ICONS.other}" width="12" height="12"></i>${displayType}</span>
    <span class="download-size">${sizeText}</span>
    <div class="list-row-actions download-actions">${actionsHtml}</div>
    ${progressHtml}
  `;

  // Row click → toggle detail panel (only for completed downloads)
  downloadItem.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.list-row-action')) return;
    if (activeDownloads.has(item.id) || item.status === 'paused') return;
    toggleDetailPanel(item, wrapper, sourceHost);
  });

  // Pause or resume (in-session)
  downloadItem.querySelector('.pause-resume-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const info = activeDownloads.get(item.id);
    if (!info) return;
    if (info.state === 'paused') {
      window.BrowserAPI.resumeDownload(info.downloadId, window.BrowserAPI.appWindowId);
    } else {
      window.BrowserAPI.pauseDownload(info.downloadId, window.BrowserAPI.appWindowId);
    }
  });

  // Resume button (cross-session, from DB)
  downloadItem.querySelector('.resume-db-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const recordId = (e.currentTarget as HTMLElement).dataset.recordId;
    window.BrowserAPI.resumeDownload(recordId, window.BrowserAPI.appWindowId);
  });

  // Cancel button
  downloadItem.querySelector('.cancel-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const info = activeDownloads.get(item.id);
    if (info) window.BrowserAPI.cancelDownload(info.downloadId, window.BrowserAPI.appWindowId);
  });

  // Delete button (for completed or paused-from-db downloads)
  if (!isActive) {
    downloadItem.querySelector('.delete-button')?.addEventListener('click', async (e: Event) => {
      e.stopPropagation();
      await window.BrowserAPI.removeDownload(window.BrowserAPI.appWindowId, item.id);
      removeItemFromList(item);
    });
  }

  wrapper.appendChild(downloadItem);
  return wrapper;
};

const appendDownloadItems = (items: DownloadRecord[]): void => {
  items.forEach((item) => downloadsListElement.appendChild(buildDownloadRow(item)));
  createIcons({ icons });
};

// Draws a row again from its record and activeDownloads, when a download
// finishes or a row that was drawn finished turns out to be running. It
// keeps the row's place in the list and whether the type filter hides it.
const rebuildRow = (recordId: string): void => {
  const wrapper = findRow(recordId)?.closest('.download-item-wrapper') as HTMLElement | null;
  const item = findItem(recordId);
  if (!wrapper || !item) return;
  const next = buildDownloadRow(item);
  next.hidden = wrapper.hidden;
  wrapper.replaceWith(next);
  createIcons({ icons });
};

// ---------------------------------------------------------------------------
// Detail panel
// ---------------------------------------------------------------------------

const toggleDetailPanel = (
  item: DownloadRecord,
  wrapper: HTMLElement,
  sourceHost: string
): void => {
  // If already selected, close it
  if (selectedItemId === item.id) {
    selectedItemId = null;
    const existingPanel = wrapper.querySelector('.detail-panel');
    if (existingPanel) existingPanel.remove();
    wrapper.querySelector('.download-item')?.classList.remove('selected');
    return;
  }

  // Close any previously open panel
  const prevPanel = downloadsListElement.querySelector('.detail-panel');
  if (prevPanel) prevPanel.remove();
  downloadsListElement
    .querySelectorAll('.download-item.selected')
    .forEach((el) => el.classList.remove('selected'));

  selectedItemId = item.id;
  wrapper.querySelector('.download-item')?.classList.add('selected');

  const displayType = getDisplayType(item);
  const iconName = getFileIcon(item.fileExtension);

  const panel = document.createElement('div');
  panel.className = 'panel detail-panel';
  panel.dataset.fileType = displayType;

  panel.innerHTML = `
    <div class="detail-inner">
      <div class="detail-preview">
        <i data-lucide="${iconName}" width="32" height="32"></i>
      </div>
      <div class="detail-metadata">
        <div class="detail-field">
          <span class="detail-field-label">File</span>
          <span class="detail-field-value">${escapeHtml(item.fileName)}</span>
        </div>
        <div class="detail-field">
          <span class="detail-field-label">Type</span>
          <span class="detail-field-value">${displayType}</span>
        </div>
        <div class="detail-field">
          <span class="detail-field-label">Size</span>
          <span class="detail-field-value">${FormatUtils.formatFileSize(item.fileSize) || 'Unknown'}</span>
        </div>
        <div class="detail-field">
          <span class="detail-field-label">Source</span>
          <span class="detail-field-value">${escapeHtml(sourceHost || item.url)}</span>
        </div>
        <div class="detail-field">
          <span class="detail-field-label">Downloaded</span>
          <span class="detail-field-value">${FormatUtils.formatDateTime(item.createdDate)}</span>
        </div>
        <div class="detail-field full-width">
          <span class="detail-field-label">Path</span>
          <span class="detail-field-value detail-path">${escapeHtml(item.fileLocation)}</span>
        </div>
      </div>
      <div class="detail-actions">
        <button class="detail-btn-primary detail-open-file">Open File</button>
        <button class="detail-btn-secondary detail-show-folder">Show in Folder</button>
        <button class="detail-btn-ghost detail-close">Close</button>
      </div>
    </div>
  `;

  // Open file
  panel.querySelector('.detail-open-file')?.addEventListener('click', () => {
    window.BrowserAPI.openDownloadedFile(item.fileLocation);
  });

  // Show in folder (opens the system file manager with the file selected)
  panel.querySelector('.detail-show-folder')?.addEventListener('click', () => {
    window.BrowserAPI.showItemInFolder(item.fileLocation);
  });

  // Close panel
  panel.querySelector('.detail-close')?.addEventListener('click', () => {
    selectedItemId = null;
    panel.remove();
    wrapper.querySelector('.download-item')?.classList.remove('selected');
  });

  wrapper.appendChild(panel);
  createIcons({ icons });
};

// ---------------------------------------------------------------------------
// Live progress
// ---------------------------------------------------------------------------

// A progress event: move the bar and update the readout and the size in
// place, so nothing under the pointer is replaced.
const updateRowProgress = (recordId: string): void => {
  const row = findRow(recordId);
  const item = findItem(recordId);
  const live = item ? getLiveProgress(item) : null;
  if (!row || !live) return;

  const fill = row.querySelector('.download-progress-fill') as HTMLElement | null;
  const readout = row.querySelector('.download-readout');
  if (!fill || !readout) {
    // Drawn as finished before this session knew it was running.
    rebuildRow(recordId);
    return;
  }
  fill.style.width = progressBarWidth(live);
  row.querySelector('.download-progress')?.classList.toggle('indeterminate', live.totalBytes <= 0);
  readout.textContent = formatProgressReadout(live);
  const sizeEl = row.querySelector('.download-size');
  if (sizeEl) sizeEl.textContent = FormatUtils.formatFileSize(live.totalBytes);
};

// Paused or resumed: the .paused class greys the bar (CSS), the readout leads
// with "Paused" or the percentage, and the same button swaps its icon, so it
// keeps keyboard focus.
const setRowPaused = (recordId: string, paused: boolean): void => {
  const row = findRow(recordId);
  const item = findItem(recordId);
  const live = item ? getLiveProgress(item) : null;
  if (!row || !live) return;

  row.classList.toggle('paused', paused);
  const readout = row.querySelector('.download-readout');
  if (readout) readout.textContent = formatProgressReadout(live);
  const button = row.querySelector('.pause-resume-btn') as HTMLElement | null;
  if (button) {
    button.title = paused ? 'Resume' : 'Pause';
    button.innerHTML = pauseResumeIconHtml(paused);
    createIcons({ icons });
  }
};

// ---------------------------------------------------------------------------
// Loading indicator
// ---------------------------------------------------------------------------

const showLoadingIndicator = (): void => {
  const loader = document.createElement('div');
  loader.id = 'loading-indicator';
  loader.className = 'loading-indicator';
  loader.textContent = 'Loading…';
  downloadsListElement.appendChild(loader);
};

const removeLoadingIndicator = (): void => {
  document.getElementById('loading-indicator')?.remove();
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const extractHostname = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

import './index.css';
import { FaviconTile } from '../../common/favicon-tile';

// What TabDragManager puts in the URL's fragment: the dragged tab.
interface TabDragPreviewData {
  title: string;
  url: string;
  faviconUrl: string | null;
  pinned: boolean;
}

function readData(): TabDragPreviewData | null {
  try {
    const data = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
    return data && typeof data === 'object' ? (data as TabDragPreviewData) : null;
  } catch {
    return null;
  }
}

function render(): void {
  const data = readData();
  const preview = document.getElementById('tab-drag-preview');
  const favicon = document.getElementById('tab-drag-preview-favicon') as HTMLImageElement | null;
  const tile = document.getElementById('tab-drag-preview-tile');
  const title = document.getElementById('tab-drag-preview-title');
  if (!data || !preview || !favicon || !tile || !title) return;

  const name = typeof data.title === 'string' && data.title ? data.title : 'New Tab';
  title.textContent = name;
  preview.classList.toggle('pinned', !!data.pinned);

  // The favicon, or the fallback tile when there's none or it fails to load
  // (DESIGN.md §5.3), as in the strip. Only local copies (data: URLs) reach it.
  const url = typeof data.url === 'string' ? data.url : '';
  const showTile = () => {
    favicon.hidden = true;
    tile.textContent = FaviconTile.letter(url);
    tile.hidden = false;
  };
  if (typeof data.faviconUrl === 'string' && data.faviconUrl.startsWith('data:')) {
    favicon.onload = () => {
      favicon.hidden = false;
      tile.hidden = true;
    };
    favicon.onerror = showTile;
    favicon.src = data.faviconUrl;
  } else {
    showTile();
  }
}

document.addEventListener('DOMContentLoaded', render);

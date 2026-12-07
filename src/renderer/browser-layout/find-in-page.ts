import { createIcons, icons } from 'lucide';

// Electron's findInPage matches literal text only, so case is the one option
// the bar offers.
let matchCase = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
const DEBOUNCE_MS = 80;

let findInput: HTMLInputElement;
let matchCounter: HTMLElement;
let prevBtn: HTMLButtonElement;
let nextBtn: HTMLButtonElement;
let closeBtn: HTMLButtonElement;
let matchCaseBtn: HTMLButtonElement;
let findBarContainer: HTMLElement;
let initialized = false;

const triggerSearch = () => {
  const raw = findInput.value;

  if (!raw) {
    matchCounter.textContent = '';
    matchCounter.classList.remove('no-match');
    findInput.classList.remove('no-match');
    prevBtn.disabled = true;
    nextBtn.disabled = true;
    window.BrowserAPI.stopFindInPage(window.BrowserAPI.appWindowId);
    return;
  }

  window.BrowserAPI.findInPage(window.BrowserAPI.appWindowId, raw, { matchCase });
};

const debouncedSearch = () => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(triggerSearch, DEBOUNCE_MS);
};

function initElements(): void {
  findBarContainer = document.getElementById('find-in-page-bar') as HTMLElement;
  findInput = document.getElementById('find-input') as HTMLInputElement;
  matchCounter = document.getElementById('match-counter') as HTMLElement;
  prevBtn = document.getElementById('prev-btn') as HTMLButtonElement;
  nextBtn = document.getElementById('next-btn') as HTMLButtonElement;
  closeBtn = document.getElementById('close-btn') as HTMLButtonElement;
  matchCaseBtn = document.getElementById('match-case-btn') as HTMLButtonElement;
}

function bindEvents(): void {
  findInput.addEventListener('input', () => {
    debouncedSearch();
  });

  findInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const text = findInput.value;
      if (!text) return;
      if (e.shiftKey) {
        window.BrowserAPI.findInPagePrevious(window.BrowserAPI.appWindowId, text, { matchCase });
      } else {
        window.BrowserAPI.findInPageNext(window.BrowserAPI.appWindowId, text, { matchCase });
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      window.BrowserAPI.hideFindInPage(window.BrowserAPI.appWindowId);
    }
  });

  findBarContainer.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.altKey && e.key === 'c') {
      e.preventDefault();
      matchCaseBtn.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      window.BrowserAPI.hideFindInPage(window.BrowserAPI.appWindowId);
    }
  });

  prevBtn.addEventListener('click', () => {
    const text = findInput.value;
    if (!text) return;
    window.BrowserAPI.findInPagePrevious(window.BrowserAPI.appWindowId, text, { matchCase });
  });

  nextBtn.addEventListener('click', () => {
    const text = findInput.value;
    if (!text) return;
    window.BrowserAPI.findInPageNext(window.BrowserAPI.appWindowId, text, { matchCase });
  });

  closeBtn.addEventListener('click', () => {
    window.BrowserAPI.hideFindInPage(window.BrowserAPI.appWindowId);
  });

  matchCaseBtn.addEventListener('click', () => {
    matchCase = !matchCase;
    matchCaseBtn.classList.toggle('active', matchCase);
    matchCaseBtn.setAttribute('aria-pressed', String(matchCase));
    triggerSearch();
  });

  prevBtn.disabled = true;
  nextBtn.disabled = true;

  window.BrowserAPI.onFindInPageResult(
    (data: { activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => {
      if (!findInput.value) {
        matchCounter.textContent = '';
        matchCounter.classList.remove('no-match');
        findInput.classList.remove('no-match');
        prevBtn.disabled = true;
        nextBtn.disabled = true;
        return;
      }

      if (data.matches === 0) {
        matchCounter.textContent = 'No matches';
        matchCounter.classList.add('no-match');
        findInput.classList.add('no-match');
        prevBtn.disabled = true;
        nextBtn.disabled = true;
      } else {
        matchCounter.textContent = `${data.activeMatchOrdinal} of ${data.matches}`;
        matchCounter.classList.remove('no-match');
        findInput.classList.remove('no-match');
        prevBtn.disabled = false;
        nextBtn.disabled = false;
      }
    }
  );
}

function resetFindBar(): void {
  findInput.value = '';
  matchCase = false;
  matchCaseBtn.classList.remove('active');
  matchCaseBtn.setAttribute('aria-pressed', 'false');
  matchCounter.textContent = '';
  matchCounter.classList.remove('no-match');
  findInput.classList.remove('no-match');
  prevBtn.disabled = true;
  nextBtn.disabled = true;
}

export function showFindBar(data?: { searchText?: string }): void {
  findBarContainer.hidden = false;
  if (data?.searchText) {
    findInput.value = data.searchText;
    triggerSearch();
  } else {
    resetFindBar();
  }
  createIcons({ icons });
  // Delay focus to ensure it wins the race against Electron's tab resize focus steal
  setTimeout(() => findInput.focus(), 50);
  window.dispatchEvent(new Event('resize'));
}

export function hideFindBar(): void {
  findBarContainer.hidden = true;
  resetFindBar();
  // Trigger resize so updateBrowserViewBounds recalculates tab position
  window.dispatchEvent(new Event('resize'));
}

export function initFindInPage(): void {
  if (initialized) return;
  initialized = true;
  initElements();
  bindEvents();

  window.BrowserAPI.onShowFindInPageBar((data?: { searchText?: string }) => {
    showFindBar(data);
  });

  window.BrowserAPI.onHideFindInPageBar(() => {
    hideFindBar();
  });
}

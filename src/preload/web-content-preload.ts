/**
 * Preload script for external web content.
 *
 * Runs before page scripts with contextIsolation: true.  Since we cannot
 * directly modify `navigator.geolocation` from the isolated preload world,
 * we use a MutationObserver to inject a <script> tag into the main-world
 * DOM the moment <html> appears — before any <head> scripts execute.
 *
 * The injected polyfill wraps navigator.geolocation so that when the system
 * provider can't give a position (POSITION_UNAVAILABLE, e.g. Linux without a
 * location service), it falls back to an IP-based lookup done by the main
 * process. That happens only after the user allowed location: the provider
 * reports POSITION_UNAVAILABLE only once permission is granted, and the main
 * process checks the grant again before looking anything up.
 */

import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { RendererToMainEventsForBrowserIPC } from '../constants/app-constants';
import type { IpGeolocationResult } from '../types/geolocation-types';

// The main-world polyfill's way to the IP lookup. Resolves to null when no
// position could be found; rejects when the page holds no location permission.
contextBridge.exposeInMainWorld('__Nav0Geo', {
  getPosition: async (): Promise<{ latitude: number; longitude: number } | null> => {
    const result: IpGeolocationResult = await ipcRenderer.invoke(
      RendererToMainEventsForBrowserIPC.WEB_CONTENT_IP_GEOLOCATION
    );
    if (result.status === 'denied') throw new Error('Location permission not granted');
    if (result.status !== 'ok') return null;
    return { latitude: result.latitude, longitude: result.longitude };
  },
});

contextBridge.exposeInMainWorld('__Nav0Share', {
  share: (data: {
    title?: string;
    text?: string;
    url?: string;
  }): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('web-share', data),
});

// ─── Notification API Bridge ───────────────────────────────────────
// Bridges web content Notification API to Electron's native notifications
// via the main process NotificationManager.

let notifEventCallback: ((data: { id: string; type: string }) => void) | null = null;

contextBridge.exposeInMainWorld('__Nav0Notify', {
  show: (data: {
    id: string;
    title: string;
    body: string;
    icon: string;
    tag: string;
    silent: boolean;
    requireInteraction: boolean;
  }): Promise<{ success?: boolean; error?: string }> =>
    ipcRenderer.invoke('notification:show', data),
  close: (id: string): void => {
    ipcRenderer.send('notification:close', id);
  },
  getPermissionSync: (): string => ipcRenderer.sendSync('notification:check-permission'),
  requestPermission: (): Promise<string> => ipcRenderer.invoke('notification:request-permission'),
  onEvent: (callback: (data: { id: string; type: string }) => void): void => {
    notifEventCallback = callback;
  },
});

ipcRenderer.on('notification:event', (_event, data: { id: string; type: string }) => {
  if (notifEventCallback) notifEventCallback(data);
});

// ─── window.alert / confirm / prompt bridge ─────────────────────────
// Native JS dialogs are spec'd as synchronous. We forward them to the main
// process via sendSync, which blocks the renderer until the in-app overlay
// returns a response — preserving site semantics (e.g. scripts that test
// confirm()'s return value before continuing).
contextBridge.exposeInMainWorld('__Nav0Dialog', {
  requestSync: (payload: {
    kind: 'alert' | 'confirm' | 'prompt';
    message: string;
    defaultValue?: string;
  }): { confirmed: boolean; value?: string } => {
    try {
      return ipcRenderer.sendSync(
        RendererToMainEventsForBrowserIPC.WEB_CONTENT_DIALOG_REQUEST,
        payload
      );
    } catch {
      return { confirmed: false };
    }
  },
});

// ─── Two-finger pinch-to-zoom ───────────────────────────────────────
// Chromium delivers a trackpad pinch to the page as a Ctrl-modified wheel
// event (fingers apart → deltaY < 0, together → deltaY > 0); the same signal
// also covers a physical Ctrl+mouse-wheel. On macOS the native magnify gesture
// reaches only the DOM — never the main-process zoom controller — so we detect
// it here and forward discrete zoom steps to the tab's main process, which
// steps the shared Chrome-style zoom ladder.
//
// deltaY is accumulated and a step is emitted each time it crosses a threshold,
// so one large mouse-wheel notch and a stream of tiny trackpad deltas both
// advance the zoom one rung at a time. A minimum interval between steps caps
// how fast a brisk pinch can travel the ladder (the per-event delta magnitude
// varies a lot by device), while the accumulator keeps building between capped
// events so gentle pinches still register. The accumulator resets between
// gestures after a short idle gap. We stay out of the way when the page already
// handled the Ctrl+wheel itself (defaultPrevented), so sites with their own
// pinch-zoom (maps, design canvases) keep working.
(function setupPinchZoom(): void {
  const STEP_THRESHOLD = 12; // accumulated |deltaY| that advances one zoom rung
  const GESTURE_RESET_MS = 200; // idle gap that starts a fresh gesture
  const MIN_STEP_INTERVAL_MS = 50; // floor between steps (caps a fast pinch)
  let accumulated = 0;
  let lastEventTime = 0;
  let lastStepTime = 0;

  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (!e.ctrlKey) return; // ordinary scroll — leave it alone
      if (e.defaultPrevented) return; // the page is doing its own zoom
      // Suppress Chromium's native page/viewport zoom; we drive zoom ourselves.
      e.preventDefault();

      const now = Date.now();
      if (now - lastEventTime > GESTURE_RESET_MS) accumulated = 0;
      lastEventTime = now;

      accumulated += e.deltaY;
      if (Math.abs(accumulated) < STEP_THRESHOLD) return;
      if (now - lastStepTime < MIN_STEP_INTERVAL_MS) return; // keep accumulating
      lastStepTime = now;

      // deltaY < 0 (fingers apart / wheel up) zooms in; > 0 zooms out.
      const direction = accumulated < 0 ? 'in' : 'out';
      accumulated = 0;
      ipcRenderer.send(RendererToMainEventsForBrowserIPC.PINCH_ZOOM, direction);
    },
    { passive: false }
  );
})();

const POLYFILL_CODE = `
(function() {
  if (window.__Nav0GeolocationPatched) return;
  window.__Nav0GeolocationPatched = true;
  if (!navigator.geolocation) return;

  var geo = navigator.geolocation;
  var nativeGetCurrentPosition = geo.getCurrentPosition.bind(geo);
  var nativeWatchPosition = geo.watchPosition.bind(geo);
  var nativeClearWatch = geo.clearWatch.bind(geo);
  var POSITION_UNAVAILABLE = 2;
  var TIMEOUT = 3;
  var MAX_TIMER_MS = 2147483647;
  var activeWatches = {};
  // Set once the system provider has answered POSITION_UNAVAILABLE in this
  // document, which it does only after the user allowed location. It won't do
  // better while the document lasts (Chromium asks it again only every 10 s or
  // so), so later calls go to the fallback at once; the main process still
  // checks the permission before every lookup.
  var providerUnavailable = false;

  function positionError(code, message) {
    return { code: code, message: message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
  }

  function unavailableError() {
    return positionError(POSITION_UNAVAILABLE, 'Position unavailable');
  }

  function always() {
    return true;
  }

  // When the caller's own timeout runs out, counted from the call as Chromium
  // counts it. Infinity when the caller set none.
  function deadlineFor(options) {
    var timeout = options && typeof options.timeout === 'number' && options.timeout >= 0
      ? options.timeout : Infinity;
    return Date.now() + timeout;
  }

  // The IP-based fallback: the one place it's used. Only after the system
  // provider answered POSITION_UNAVAILABLE. The main process looks the
  // position up only if the page's origin holds location permission; if it
  // doesn't, onDenied runs instead (or the provider's error is reported).
  function approximatePositionFallback(providerError, deadline, isWanted, success, error, onDenied) {
    var settled = false;
    var timer = null;
    function settle() {
      if (settled) return false;
      settled = true;
      if (timer) clearTimeout(timer);
      return isWanted();
    }
    function fail(err) {
      if (settle() && error) error(err);
    }
    if (!window.__Nav0Geo || !window.__Nav0Geo.getPosition) {
      fail(providerError);
      return;
    }
    var remaining = deadline - Date.now();
    if (remaining <= 0) {
      fail(positionError(TIMEOUT, 'Timeout expired'));
      return;
    }
    if (remaining <= MAX_TIMER_MS) {
      timer = setTimeout(function() { fail(positionError(TIMEOUT, 'Timeout expired')); }, remaining);
    }
    window.__Nav0Geo.getPosition().then(function(result) {
      if (!result) {
        fail(providerError);
        return;
      }
      if (!settle()) return;
      success({
        coords: {
          latitude: result.latitude,
          longitude: result.longitude,
          accuracy: 5000,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null
        },
        timestamp: Date.now()
      });
    }, function() {
      if (!onDenied) {
        fail(providerError);
      } else if (settle()) {
        onDenied();
      }
    });
  }

  geo.getCurrentPosition = function(success, error, options) {
    var deadline = deadlineFor(options);
    function viaProvider() {
      nativeGetCurrentPosition(success, function(err) {
        if (err && err.code === POSITION_UNAVAILABLE) {
          providerUnavailable = true;
          approximatePositionFallback(err, deadline, always, success, error);
        } else if (error) {
          error(err);
        }
      }, options);
    }
    if (providerUnavailable && typeof success === 'function') {
      approximatePositionFallback(unavailableError(), deadline, always, success, error, viaProvider);
    } else {
      viaProvider();
    }
  };

  geo.watchPosition = function(success, error, options) {
    // Where the watch's fallback is: 'none' (not used), 'pending' (looking),
    // 'answered' (it gave the watch a position) or 'failed' (it reported an
    // error).
    var fallback = 'none';
    var deadline = deadlineFor(options);
    function isWanted() {
      return activeWatches[watchId] === true;
    }
    function fallBack(providerError, onDenied) {
      fallback = 'pending';
      approximatePositionFallback(providerError, deadline, isWanted, function(position) {
        fallback = 'answered';
        success(position);
      }, function(err) {
        fallback = 'failed';
        if (error) error(err);
      }, onDenied);
    }
    var watchId = nativeWatchPosition(success, function(err) {
      if (err && err.code === POSITION_UNAVAILABLE) {
        providerUnavailable = true;
        if (fallback === 'none') {
          fallBack(err);
          return;
        }
        // The provider keeps reporting it every few seconds. While the
        // fallback is looking, or once it has given a position, that's
        // nothing new for the page.
        if (fallback !== 'failed') return;
      }
      if (error) error(err);
    }, options);
    activeWatches[watchId] = true;
    if (providerUnavailable) {
      fallBack(unavailableError(), function() {
        fallback = 'none';
      });
    }
    return watchId;
  };

  geo.clearWatch = function(watchId) {
    delete activeWatches[watchId];
    return nativeClearWatch(watchId);
  };
})();
`;

const NOTIFICATION_POLYFILL_CODE = `
(function() {
  if (window.__Nav0NotificationPatched) return;
  window.__Nav0NotificationPatched = true;
  if (!window.__Nav0Notify) return;

  var _permission = window.__Nav0Notify.getPermissionSync() || 'default';
  var _instances = {};

  function Nav0Notification(title, options) {
    if (!(this instanceof Nav0Notification)) {
      throw new TypeError("Failed to construct 'Notification': Please use the 'new' operator.");
    }
    if (arguments.length === 0) {
      throw new TypeError("Failed to construct 'Notification': 1 argument required, but only 0 present.");
    }

    options = options || {};
    var self = this;

    this._id = 'n-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
    this.title = String(title);
    this.body = options.body != null ? String(options.body) : '';
    this.icon = options.icon != null ? String(options.icon) : '';
    this.tag = options.tag != null ? String(options.tag) : '';
    this.data = options.data !== undefined ? options.data : null;
    this.silent = !!options.silent;
    this.requireInteraction = !!options.requireInteraction;
    this.dir = options.dir || 'auto';
    this.lang = options.lang || '';
    this.badge = options.badge != null ? String(options.badge) : '';
    this.image = options.image != null ? String(options.image) : '';
    this.timestamp = options.timestamp || Date.now();

    this.onclick = null;
    this.onclose = null;
    this.onerror = null;
    this.onshow = null;

    this._listeners = {};

    _instances[this._id] = this;

    window.__Nav0Notify.show({
      id: this._id,
      title: this.title,
      body: this.body,
      icon: this.icon,
      tag: this.tag,
      silent: this.silent,
      requireInteraction: this.requireInteraction,
    }).then(function(result) {
      if (result && result.error) {
        var evt = new Event('error');
        self.dispatchEvent(evt);
      }
    }).catch(function() {
      var evt = new Event('error');
      self.dispatchEvent(evt);
    });
  }

  Nav0Notification.prototype.close = function() {
    window.__Nav0Notify.close(this._id);
    delete _instances[this._id];
  };

  Nav0Notification.prototype.addEventListener = function(type, listener) {
    if (typeof listener !== 'function') return;
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(listener);
  };

  Nav0Notification.prototype.removeEventListener = function(type, listener) {
    if (!this._listeners[type]) return;
    this._listeners[type] = this._listeners[type].filter(function(l) { return l !== listener; });
  };

  Nav0Notification.prototype.dispatchEvent = function(event) {
    var listeners = this._listeners[event.type] || [];
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i].call(this, event); } catch(e) { console.error(e); }
    }
    var handler = this['on' + event.type];
    if (typeof handler === 'function') {
      try { handler.call(this, event); } catch(e) { console.error(e); }
    }
    return true;
  };

  Object.defineProperty(Nav0Notification, 'permission', {
    get: function() { return _permission; },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(Nav0Notification, 'maxActions', {
    get: function() { return 0; },
    configurable: true,
    enumerable: true,
  });

  Nav0Notification.requestPermission = function(callback) {
    return window.__Nav0Notify.requestPermission().then(function(result) {
      _permission = result;
      if (typeof callback === 'function') callback(result);
      return result;
    });
  };

  // Route events from main process to notification instances
  window.__Nav0Notify.onEvent(function(data) {
    var notif = _instances[data.id];
    if (!notif) return;
    var event = new Event(data.type);
    notif.dispatchEvent(event);
    if (data.type === 'close') {
      delete _instances[data.id];
    }
  });

  window.Notification = Nav0Notification;
})();
`;

const DIALOG_POLYFILL_CODE = `
(function() {
  if (window.__Nav0DialogPatched) return;
  window.__Nav0DialogPatched = true;
  if (!window.__Nav0Dialog || typeof window.__Nav0Dialog.requestSync !== 'function') return;

  function toMessage(v) {
    if (v === undefined) return '';
    try { return String(v); } catch (_) { return ''; }
  }

  window.alert = function(message) {
    window.__Nav0Dialog.requestSync({ kind: 'alert', message: toMessage(message) });
  };

  window.confirm = function(message) {
    var res = window.__Nav0Dialog.requestSync({ kind: 'confirm', message: toMessage(message) });
    return !!(res && res.confirmed);
  };

  window.prompt = function(message, defaultValue) {
    var res = window.__Nav0Dialog.requestSync({
      kind: 'prompt',
      message: toMessage(message),
      defaultValue: defaultValue === undefined || defaultValue === null ? '' : toMessage(defaultValue),
    });
    if (!res || !res.confirmed) return null;
    return res.value == null ? '' : res.value;
  };
})();
`;

const SHARE_POLYFILL_CODE = `
(function() {
  if (window.__Nav0SharePatched) return;
  window.__Nav0SharePatched = true;

  navigator.canShare = function(data) {
    if (!data) return false;
    if (data.files && data.files.length > 0) return false;
    if (!data.title && !data.text && !data.url) return false;
    if (data.url) {
      try { new URL(data.url); } catch(e) {
        try { new URL(data.url, location.href); } catch(e2) { return false; }
      }
    }
    return true;
  };

  navigator.share = function(data) {
    if (!data || typeof data !== 'object') {
      return Promise.reject(new TypeError('Invalid share data'));
    }
    if (data.files && data.files.length > 0) {
      return Promise.reject(new TypeError('File sharing is not supported'));
    }
    if (!data.title && !data.text && !data.url) {
      return Promise.reject(new TypeError('Share data must have at least one of: title, text, url'));
    }
    var shareData = { title: data.title, text: data.text, url: data.url };
    if (shareData.url) {
      try {
        shareData.url = new URL(shareData.url, location.href).href;
      } catch(e) {
        return Promise.reject(new TypeError('Invalid URL: ' + shareData.url));
      }
    }
    if (!window.__Nav0Share || !window.__Nav0Share.share) {
      return Promise.reject(new DOMException('Share API unavailable', 'AbortError'));
    }
    return window.__Nav0Share.share(shareData).then(function(result) {
      if (!result || !result.success) {
        throw new DOMException(result && result.error || 'Share failed', 'AbortError');
      }
      try {
        var toast = document.createElement('div');
        toast.textContent = 'Copied to clipboard';
        toast.setAttribute('style',
          'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);' +
          'background:rgba(0,0,0,0.8);color:#fff;padding:8px 16px;border-radius:8px;' +
          'font-size:14px;z-index:2147483647;pointer-events:none;' +
          'animation:nav0-share-fade 2s forwards;font-family:system-ui,sans-serif;'
        );
        var style = document.createElement('style');
        style.textContent = '@keyframes nav0-share-fade{0%{opacity:1}70%{opacity:1}100%{opacity:0}}';
        document.body.appendChild(style);
        document.body.appendChild(toast);
        setTimeout(function() { toast.remove(); style.remove(); }, 2000);
      } catch(e) {}
      return undefined;
    });
  };
})();
`;

function injectPolyfill(): void {
  try {
    // Skip injection on pages with strict CSP that blocks inline scripts.
    // Check for a meta CSP tag; server-sent CSP headers can't be read from
    // the preload, but the try/catch below handles that case silently.
    const cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
    if (cspMeta) {
      const content = cspMeta.getAttribute('content') || '';
      if (content.includes('script-src') && !content.includes("'unsafe-inline'")) {
        return; // CSP would block inline script injection
      }
    }

    const code =
      POLYFILL_CODE + SHARE_POLYFILL_CODE + NOTIFICATION_POLYFILL_CODE + DIALOG_POLYFILL_CODE;

    // Use a blob URL instead of inline script to avoid CSP violations.
    // Blob URLs are allowed by most CSPs that include 'blob:' in script-src.
    const blob = new Blob([code], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const script = document.createElement('script');
    script.src = blobUrl;
    script.onload = () => {
      URL.revokeObjectURL(blobUrl);
      script.remove();
    };
    script.onerror = () => {
      URL.revokeObjectURL(blobUrl);
      script.remove();
    };
    (document.head || document.documentElement).appendChild(script);
  } catch {
    // Ignore injection errors
  }
}

// Observe the document for the first element addition (the <html> tag from
// the incoming page) and inject the polyfill immediately. This fires as a
// microtask before synchronous <head> scripts execute.
const observer = new MutationObserver(() => {
  if (document.documentElement) {
    observer.disconnect();
    injectPolyfill();
  }
});

observer.observe(document, { childList: true, subtree: true });

// Also inject for the initial about:blank document if <html> already exists
if (document.documentElement) {
  injectPolyfill();
}

// ─── window.chrome.runtime polyfill for Google domains ────────────────
// Many Google properties (accounts.google.com sign-in, Gmail, etc.) probe
// `window.chrome.runtime.connect` to confirm they're running in real Chrome.
// In Electron `window.chrome` is undefined, so the check fails and Google
// blocks sign-in or refuses to load — even when the User-Agent is a
// perfectly-aligned Chrome string. Injecting a minimal stub satisfies the
// probe. Same fix Min Browser applies in js/preload/siteUnbreak.js.
//
// Hangouts and Drive are excluded because Min found defining window.chrome
// breaks them (Hangouts tries to talk to a non-existent extension; Drive's
// file viewer behaves similarly). See:
// https://github.com/minbrowser/min/issues/1051 and the comments in
// siteUnbreak.js.
//
// Use webFrame.executeJavaScript instead of an inline <script> blob: Google
// ships a strict CSP via response header that the preload can't inspect
// (only meta CSP is visible from here), so the existing injectPolyfill
// blob-URL path may be blocked. webFrame.executeJavaScript runs in the
// page's main world and bypasses CSP entirely.
function injectGoogleChromeRuntimeStub(): void {
  try {
    const host = window.location.hostname;
    const isGoogleHost =
      (host === 'google.com' || host.endsWith('.google.com')) &&
      host !== 'hangouts.google.com' &&
      host !== 'drive.google.com';
    if (!isGoogleHost) return;

    const code = `
      (function () {
        if (window.chrome && window.chrome.runtime) return;
        var noop = function () {};
        var stubPort = {
          name: '',
          onMessage: { addListener: noop, removeListener: noop, hasListener: function () { return false; } },
          onDisconnect: { addListener: noop, removeListener: noop, hasListener: function () { return false; } },
          postMessage: noop,
          disconnect: noop,
        };
        var runtime = {
          id: undefined,
          connect: function () { return stubPort; },
          sendMessage: function () {},
          onMessage: { addListener: noop, removeListener: noop, hasListener: function () { return false; } },
          onConnect: { addListener: noop, removeListener: noop, hasListener: function () { return false; } },
        };
        if (!window.chrome) {
          Object.defineProperty(window, 'chrome', { value: { runtime: runtime }, writable: true, configurable: true });
        } else {
          window.chrome.runtime = runtime;
        }
      })();
    `;
    webFrame.executeJavaScript(code).catch(() => {
      /* ignore */
    });
  } catch {
    // Ignore — preload should never throw into the page.
  }
}

injectGoogleChromeRuntimeStub();

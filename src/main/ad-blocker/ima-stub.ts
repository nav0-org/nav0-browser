/**
 * Neutered Google IMA SDK.
 *
 * Served in place of https://imasdk.googleapis.com/js/sdkloader/ima3.js when
 * the ad blocker is on: SettingsEnforcer redirects that request to the
 * nav0-stub:// scheme, whose handler (stub-protocol.ts) returns this script.
 * This is the same technique as uBlock Origin's `google-ima.js` redirect
 * resource: video players that hard-depend on `google.ima` receive an SDK
 * whose AdsLoader immediately reports an empty AdsManager, so the player
 * proceeds to content and never requests an ad.
 *
 * Delivering the stub as the SDK response, rather than pre-defining
 * `window.google.ima` in every page, means it only exists in pages that
 * actually asked for IMA. Pages that never load IMA keep a pristine global
 * scope, which matters: several bot-detection products treat an unexpected
 * `window.google` object or patched built-ins as an automation signal.
 */

export function isImaSdkLoaderUrl(url: URL): boolean {
  return url.hostname === 'imasdk.googleapis.com' && url.pathname === '/js/sdkloader/ima3.js';
}

export const IMA_SDK_STUB_SCRIPT = `(function() {
  'use strict';
  if (window.google && window.google.ima) return;

  function NoopFn() {}
  function EventTarget() { this._handlers = {}; }
  EventTarget.prototype.addEventListener = function(e, fn) {
    if (!this._handlers[e]) this._handlers[e] = [];
    this._handlers[e].push(fn);
  };
  EventTarget.prototype.removeEventListener = function(e, fn) {
    if (!this._handlers[e]) return;
    this._handlers[e] = this._handlers[e].filter(function(h) { return h !== fn; });
  };
  EventTarget.prototype._fire = function(e, data) {
    var handlers = this._handlers[e] || [];
    for (var i = 0; i < handlers.length; i++) {
      try { handlers[i](data); } catch(ex) {}
    }
  };

  function AdDisplayContainer() {}
  AdDisplayContainer.prototype.initialize = NoopFn;
  AdDisplayContainer.prototype.destroy = NoopFn;

  function AdsRenderingSettings() {}

  function CompanionAdSelectionSettings() {}
  CompanionAdSelectionSettings.CreativeType = { ALL: 'ALL', IMAGE: 'IMAGE', FLASH: 'FLASH' };
  CompanionAdSelectionSettings.ResourceType = { ALL: 'ALL', HTML: 'HTML', IFRAME: 'IFRAME', STATIC: 'STATIC' };
  CompanionAdSelectionSettings.SizeCriteria = { IGNORE: 'IGNORE', SELECT_EXACT_MATCH: 'SELECT_EXACT_MATCH', SELECT_NEAR_MATCH: 'SELECT_NEAR_MATCH' };

  function AdsManager() {
    EventTarget.call(this);
  }
  AdsManager.prototype = Object.create(EventTarget.prototype);
  AdsManager.prototype.constructor = AdsManager;
  AdsManager.prototype.getCuePoints = function() { return []; };
  AdsManager.prototype.destroy = NoopFn;
  AdsManager.prototype.init = NoopFn;
  AdsManager.prototype.start = NoopFn;
  AdsManager.prototype.stop = NoopFn;
  AdsManager.prototype.skip = NoopFn;
  AdsManager.prototype.pause = NoopFn;
  AdsManager.prototype.resume = NoopFn;
  AdsManager.prototype.resize = NoopFn;
  AdsManager.prototype.setVolume = NoopFn;
  AdsManager.prototype.getVolume = function() { return 1; };
  AdsManager.prototype.collapse = NoopFn;
  AdsManager.prototype.expand = NoopFn;
  AdsManager.prototype.getRemainingTime = function() { return 0; };
  AdsManager.prototype.getAdSkippableState = function() { return false; };
  AdsManager.prototype.isCustomClickTrackingUsed = function() { return false; };
  AdsManager.prototype.isCustomPlaybackUsed = function() { return false; };
  AdsManager.prototype.discardAdBreak = NoopFn;
  AdsManager.prototype.updateAdsRenderingSettings = NoopFn;

  function AdsManagerLoadedEvent(adsManager) {
    this.type = 'ADS_MANAGER_LOADED';
    this._adsManager = adsManager;
  }
  AdsManagerLoadedEvent.Type = { ADS_MANAGER_LOADED: 'ADS_MANAGER_LOADED' };
  AdsManagerLoadedEvent.prototype.getAdsManager = function() { return this._adsManager; };
  AdsManagerLoadedEvent.prototype.getUserRequestContext = function() { return {}; };

  function AdsLoader(container) {
    EventTarget.call(this);
    this._container = container;
  }
  AdsLoader.prototype = Object.create(EventTarget.prototype);
  AdsLoader.prototype.constructor = AdsLoader;
  AdsLoader.prototype.contentComplete = NoopFn;
  AdsLoader.prototype.destroy = NoopFn;
  AdsLoader.prototype.getSettings = function() { return new ImaSdkSettings(); };
  AdsLoader.prototype.requestAds = function() {
    var self = this;
    var mgr = new AdsManager();
    // Fire ADS_MANAGER_LOADED so the player thinks ads loaded (but there are none)
    setTimeout(function() {
      self._fire('ADS_MANAGER_LOADED', new AdsManagerLoadedEvent(mgr));
    }, 5);
  };

  function AdsRequest() {}
  AdsRequest.prototype.setAdWillAutoPlay = NoopFn;
  AdsRequest.prototype.setAdWillPlayMuted = NoopFn;
  AdsRequest.prototype.setContinuousPlayback = NoopFn;

  function AdError(msg) { this.message = msg || ''; this.type = 'adError'; }
  AdError.ErrorCode = {};
  AdError.prototype.getErrorCode = function() { return 0; };
  AdError.prototype.getVastErrorCode = function() { return 0; };
  AdError.prototype.getMessage = function() { return this.message; };
  AdError.prototype.getType = function() { return this.type; };
  AdError.prototype.getInnerError = function() { return null; };

  function AdErrorEvent(error) { this.type = 'AD_ERROR'; this._error = error; }
  AdErrorEvent.Type = { AD_ERROR: 'AD_ERROR' };
  AdErrorEvent.prototype.getError = function() { return this._error; };
  AdErrorEvent.prototype.getUserRequestContext = function() { return {}; };

  function AdEvent(type) { this.type = type; }
  AdEvent.Type = {
    AD_BREAK_READY: 'adBreakReady', AD_BUFFERING: 'adBuffering',
    AD_CAN_PLAY: 'adCanPlay', AD_METADATA: 'adMetadata',
    ALL_ADS_COMPLETED: 'allAdsCompleted', CLICK: 'click',
    COMPLETE: 'complete', CONTENT_PAUSE_REQUESTED: 'contentPauseRequested',
    CONTENT_RESUME_REQUESTED: 'contentResumeRequested',
    DURATION_CHANGE: 'durationChange', FIRST_QUARTILE: 'firstQuartile',
    IMPRESSION: 'impression', INTERACTION: 'interaction',
    LINEAR_CHANGED: 'linearChanged', LOADED: 'loaded', LOG: 'log',
    MIDPOINT: 'midpoint', PAUSED: 'pause', RESUMED: 'resume',
    SKIPPABLE_STATE_CHANGED: 'skippableStateChanged',
    SKIPPED: 'skip', STARTED: 'start',
    THIRD_QUARTILE: 'thirdQuartile', USER_CLOSE: 'userClose',
    VIDEO_CLICKED: 'videoClicked', VIDEO_ICON_CLICKED: 'videoIconClicked',
    VOLUME_CHANGED: 'volumeChange', VOLUME_MUTED: 'mute'
  };
  AdEvent.prototype.getAd = function() { return {}; };
  AdEvent.prototype.getAdData = function() { return {}; };

  function ImaSdkSettings() {}
  ImaSdkSettings.CompanionBackfillMode = { ALWAYS: 'always', ON_MASTER_AD: 'on_master_ad' };
  ImaSdkSettings.VpaidMode = { DISABLED: 0, ENABLED: 1, INSECURE: 2 };
  ImaSdkSettings.prototype.getCompanionBackfill = NoopFn;
  ImaSdkSettings.prototype.setCompanionBackfill = NoopFn;
  ImaSdkSettings.prototype.setAutoPlayAdBreaks = NoopFn;
  ImaSdkSettings.prototype.getDisableCustomPlaybackForIOS10Plus = function() { return false; };
  ImaSdkSettings.prototype.setDisableCustomPlaybackForIOS10Plus = NoopFn;
  ImaSdkSettings.prototype.setLocale = NoopFn;
  ImaSdkSettings.prototype.setNumRedirects = NoopFn;
  ImaSdkSettings.prototype.setPlayerType = NoopFn;
  ImaSdkSettings.prototype.setPlayerVersion = NoopFn;
  ImaSdkSettings.prototype.setVpaidAllowed = NoopFn;
  ImaSdkSettings.prototype.setVpaidMode = NoopFn;
  ImaSdkSettings.prototype.setSessionId = NoopFn;
  ImaSdkSettings.prototype.setStreamCorrelator = NoopFn;
  ImaSdkSettings.prototype.getLocale = function() { return ''; };
  ImaSdkSettings.prototype.getPlayerType = function() { return ''; };
  ImaSdkSettings.prototype.getPlayerVersion = function() { return ''; };

  function ViewMode() {}
  ViewMode.FULLSCREEN = 'fullscreen';
  ViewMode.NORMAL = 'normal';

  if (!window.google) window.google = {};
  window.google.ima = {
    AdDisplayContainer: AdDisplayContainer,
    AdError: AdError,
    AdErrorEvent: AdErrorEvent,
    AdEvent: AdEvent,
    AdsLoader: AdsLoader,
    AdsManager: AdsManager,
    AdsManagerLoadedEvent: AdsManagerLoadedEvent,
    AdsRenderingSettings: AdsRenderingSettings,
    AdsRequest: AdsRequest,
    CompanionAdSelectionSettings: CompanionAdSelectionSettings,
    ImaSdkSettings: ImaSdkSettings,
    OmidAccessMode: { DOMAIN: 'domain', FULL: 'full', LIMITED: 'limited' },
    OmidVerificationVendor: {},
    UiElements: { COUNTDOWN: 'countdown', AD_ATTRIBUTION: 'adAttribution' },
    UniversalAdIdInfo: NoopFn,
    ViewMode: ViewMode,
    VERSION: '3.0.0',
    settings: new ImaSdkSettings()
  };
})();
`;

/**
 * Ad-blocker lists: blocked domains and URL patterns for the network layer
 * (SettingsEnforcer) and cosmetic selectors for the stylesheet layer (Tab).
 */

// Well-known ad and tracking domains
export const AD_BLOCK_DOMAINS: string[] = [
  // Google Ads & Analytics
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  // Note: googletagmanager.com removed — some sites (e.g. Spotify) use GTM
  // to bootstrap critical app configuration, not just analytics
  'googletagservices.com',
  'pagead2.googlesyndication.com',
  'adservice.google.com',
  'ade.googlesyndication.com',
  'imasdk.googleapis.com',
  'fundingchoicesmessages.google.com',
  'tpc.googlesyndication.com',
  'securepubads.g.doubleclick.net',
  'ad.doubleclick.net',
  'stats.g.doubleclick.net',
  'cm.g.doubleclick.net',
  's0.2mdn.net',
  'z.moatads.com',
  'geo.moatads.com',
  'px.moatads.com',

  // Facebook / Meta
  // Note: facebook.net and connect.facebook.net removed — blocking them
  // breaks "Login with Facebook" on third-party sites. Tracking is still
  // mitigated by third-party cookie blocking.
  'pixel.facebook.com',
  'an.facebook.com',

  // Amazon Ads
  'amazon-adsystem.com',
  'aax.amazon-adsystem.com',
  'assoc-amazon.com',

  // Adobe / Demdex
  'adobedtm.com',
  'demdex.net',
  'omtrdc.net',
  'everesttech.net',

  // Major Ad Networks
  'adnxs.com',
  'adsrvr.org',
  'adform.net',
  'serving-sys.com',
  'criteo.com',
  'criteo.net',
  'casalemedia.com',
  'rubiconproject.com',
  'pubmatic.com',
  'openx.net',
  'bidswitch.net',
  'mathtag.com',
  'rlcdn.com',
  'contextweb.com',
  'indexexchange.com',
  'smartadserver.com',
  'yieldmo.com',
  'tribalfusion.com',
  'undertone.com',
  'zedo.com',
  'sovrn.com',
  'lijit.com',
  'districtm.io',
  'spotxchange.com',
  'spotx.tv',
  'sharethrough.com',
  'teads.tv',
  'yldbt.com',
  'medianet.com',
  'media.net',
  '33across.com',
  'triplelift.com',
  'gumgum.com',
  'rhythmone.com',
  'conversantmedia.com',
  'valueclick.com',

  // Video Ad Networks & VAST/VPAID
  'vdo.ai',
  'vidoomy.com',
  'connatix.com',
  'primis.tech',
  'aniview.com',
  'cedato.com',
  'unruly.co',
  'vi.ai',
  'viralize.com',
  'springserve.com',
  'videohub.tv',
  'innovid.com',
  'extremereach.io',
  'flashtalking.com',
  'jivox.com',
  'brightroll.com',
  'tubemogul.com',
  'videologygroup.com',
  'adap.tv',
  'selectmedia.asia',
  'sekindo.com',
  'vertamedia.com',
  'chocolate-platform.com',
  'beachfront.com',
  'synacor.com',
  'vid.springserve.com',
  'ads.stickyadstv.com',
  'vast.adsrvr.org',
  'vpaid.pubmatic.com',
  'vdopia.com',
  'mantisadnetwork.com',
  'avocet.io',
  'nexage.com',

  // Content Recommendation
  'taboola.com',
  'cdn.taboola.com',
  'outbrain.com',
  'cdn.outbrain.com',
  'revcontent.com',
  'mgid.com',
  'content.ad',
  'contentad.net',
  'nativo.com',
  'zergnet.com',
  'dianomi.com',
  'yahoogemini.com',
  'adblade.com',

  // Analytics & Tracking
  'hotjar.com',
  'fullstory.com',
  'mouseflow.com',
  'crazyegg.com',
  'luckyorange.com',
  'clicktale.net',
  'newrelic.com',
  'nr-data.net',
  'chartbeat.com',
  'parsely.com',
  'segment.com',
  'segment.io',
  'mixpanel.com',
  'amplitude.com',
  'heap.io',
  'heapanalytics.com',
  'quantserve.com',
  'scorecardresearch.com',
  'moatads.com',
  'comscore.com',
  'imrworldwide.com',
  'statcounter.com',
  'webtrends.com',
  'kissmetrics.com',
  'optimizely.com',
  'branch.io',
  'appsflyer.com',
  'adjust.com',
  'kochava.com',
  'singular.net',
  'clicky.com',
  'histats.com',
  'getclicky.com',
  'onecount.net',
  'effectivemeasure.net',

  // Data Management Platforms
  'bluekai.com',
  'krxd.net',
  'exelator.com',
  'eyeota.net',
  'lotame.com',
  'crwdcntrl.net',

  // Social Widgets & Sharing
  'sharethis.com',
  'addthis.com',
  'addtoany.com',

  // Retargeting & Remarketing
  'adroll.com',
  'perfectaudience.com',
  'retargeter.com',

  // Yahoo / Verizon Media
  'ads.yahoo.com',
  'advertising.com',
  'adtech.de',
  'gemini.yahoo.com',
  'bluelithium.com',

  // Microsoft Ads
  'ads.microsoft.com',
  'bat.bing.com',
  'bingads.microsoft.com',

  // Twitter/X Ads
  'ads-twitter.com',
  'ads-api.twitter.com',
  'analytics.twitter.com',

  // LinkedIn Ads
  'ads.linkedin.com',
  'snap.licdn.com',

  // Pinterest Ads
  'ads.pinterest.com',
  'ct.pinterest.com',

  // TikTok Ads
  'ads.tiktok.com',
  'analytics.tiktok.com',

  // PopUp / PopUnder / Interstitial
  'popads.net',
  'popcash.net',
  'propellerads.com',
  'juicyads.com',
  'exoclick.com',
  'trafficfactory.biz',
  'hilltopads.net',
  'clickadu.com',
  'admaven.com',
  'adcash.com',
  'evadav.com',
  'pushwoosh.com',
  'pushengage.com',
  // Note: onesignal.com removed — it's a legitimate push notification
  // service used by many sites, not an ad network
  'pushcrew.com',
  'subscribers.com',

  // Ad Verification
  'doubleverify.com',
  'adsafeprotected.com',
  'grapeshot.co.uk',
  'moat.com',
  'iasds01.com',

  // Mobile Ad Networks
  'adcolony.com',
  'inmobi.com',
  'mopub.com',
  'vungle.com',
  'applovin.com',
  'chartboost.com',
  'admob.com',
  'flurry.com',
  'ironsrc.com',
  'smaato.com',
  'tapjoy.com',
  'startapp.com',

  // Additional Ad Exchanges
  'liadm.com',
  'intentiq.com',
  'adsymptotic.com',
  'adlightning.com',
  'confiant-integrations.net',
  'id5-sync.com',

  // Affiliate & Click Tracking
  'bounceexchange.com',
  'narrativ.com',
  'skimresources.com',
  'skimlinks.com',
  'impact.com',
  'clickbank.net',
  'cj.com',
  'dpbolvw.net',
  'jdoqocy.com',
  'kqzyfj.com',
  'qksrv.net',
  'anrdoezrs.net',
  'commission-junction.com',
  'emjcd.com',
  'tqlkg.com',
  'awltovhc.com',
  'ftjcfx.com',
  'lduhtrp.net',
  'apmebf.com',

  // India-Specific Ad Networks & Providers
  'colombiaonline.com',
  'clmbtech.com',
  'jsrdn.com',
  'vserv.com',
  'inuxu.com',
  'vertoz.com',
  'adgebra.in',
  'izooto.com',
  'affle.com',
  'pokkt.com',
  'tyroo.com',
  'seventynine.in',
  'adyogi.com',
  'silverpush.co',
  'netcore.co.in',
  'moengage.com',
  'webengage.com',
  'clevertap.com',
  'vizury.com',
  'jeeng.com',
  'gamooga.com',
  'onclickmedia.net',
  'revx.io',
  'lemmadigital.com',

  // Consent / Cookie Wall (tracking-related)
  // Note: cdn.cookielaw.org removed — blocking it breaks sites like Spotify
  // that depend on OneTrust for initialization
  'consent.cookiebot.com',
  'quantcast.mgr.consensu.org',
  'cmpv2.ad.gt',
  'consensu.org',

  // Ad Monetization Platforms
  'revrtb.com',
  'adsnative.com',
  'realsrv.com',
  'onaudience.com',
  'zemanta.com',
  'lockerdome.com',
  'snigelweb.com',
  'snigel.com',
  'mediavine.com',
  'adthrive.com',
  'ezoic.net',
  'ezoic.com',
  'ezojs.com',
  'monumetric.com',
  'freestar.com',
  'nitropay.com',
  'venatus.com',
  'playwire.com',
  'setupad.com',
  'mc.yandex.ru',
  'an.yandex.ru',
];

// URL path patterns that indicate ad content
export const AD_URL_PATTERNS: RegExp[] = [
  /\/ads\//i,
  /\/advert/i,
  /\/banner[s]?\//i,
  /\/sponsor/i,
  /\/pixel[s]?\//i,
  /\/tracking\//i,
  /\/tracker\//i,
  /\/beacon\//i,
  /[?&]ad_/i,
  /[?&]adid=/i,
  /[?&]adserver/i,
  /\/pagead\//i,
  /\/aclk\?/i,
  /\/adsense/i,
  /\/adview/i,
  /\/adclick/i,
  /\/getads[/?]/i,
  /\/showads[/?]/i,
  /\/pop(?:up|under)/i,
  /\/interstitial/i,
  /\/ad-iframe/i,
  /\/ad_iframe/i,
  // Video ad patterns
  /\/vast\//i,
  /\/vast\.xml/i,
  /\/vpaid\//i,
  /\/vmap\//i,
  /[?&]vast=/i,
  /\/preroll/i,
  /\/midroll/i,
  /\/postroll/i,
  /\/video[_-]?ads?[/?]/i,
  /\/instream/i,
  /\/outstream/i,
  /\/adunit/i,
  /\/ad[_-]?tag/i,
  /\/ima3?\//i,
  /[?&]ad_rule=/i,
  /[?&]cust_params=.*ad/i,
];

/*
 * ---------------------------------------------------------------------------
 * Cosmetic filtering
 * ---------------------------------------------------------------------------
 * These selectors are injected as CSS (display: none) into every page where
 * the ad blocker is active. CSS cannot ask "is this element real content?",
 * so precision is the only safeguard: a hidden add-to-cart bar or a hidden
 * captcha frame does far more damage than one visible ad.
 *
 * Earlier versions matched bare substrings such as [class*="sticky-ad"] and
 * [class*="adbox"], which also hid "sticky-add-to-cart", "headbox" and
 * "loadbox", and [style*="z-index: 2147483647"], which hid captcha challenge
 * frames. The rules below are generated so that an ad token is recognised
 * only when it is delimited: at the start of a class token and followed by
 * the end of the token or by "-", or as a whole token. "sticky-ad" therefore
 * matches "sticky-ad" and "sticky-ad-wrapper" but never "sticky-add-to-cart",
 * and "ad-overlay" never matches "load-overlay".
 *
 * The cosmetic layer is deliberately the only thing the ad blocker puts into
 * a page. Request blocking (AD_BLOCK_DOMAINS / AD_URL_PATTERNS) does the
 * heavy lifting in SettingsEnforcer, the IMA SDK is neutralised by a request
 * redirect (ima-stub.ts), and nothing patches page built-ins or defines
 * globals. That is the same division of labour uBlock Origin uses, and it is
 * what keeps bot-detection services from reading the ad blocker as an
 * automation tool.
 */

// Hyphenated ad tokens. Each one is matched as a whole class token, as a
// whole token with a plural "s", and as the start of a class token followed
// by "-" ("video-ad-container"). The underscore spelling is matched as a
// whole token only.
const AD_CLASS_TOKENS: readonly string[] = [
  // "ad-" prefixed containers
  'ad-container',
  'ad-wrapper',
  'ad-banner',
  'ad-slot',
  'ad-unit',
  'ad-zone',
  'ad-placement',
  'ad-overlay',
  'ad-box',
  'ad-player',
  'ad-holder',
  'ad-space',
  'ad-placeholder',
  'ad-frame',
  'ad-iframe',
  'ad-widget',
  'ad-label',
  'ads-wrapper',
  'ads-container',
  // "-ad" suffixed placements
  'banner-ad',
  'sidebar-ad',
  'display-ad',
  'native-ad',
  'sticky-ad',
  'inline-ad',
  'footer-ad',
  'header-ad',
  'floating-ad',
  'interstitial-ad',
  'overlay-ad',
  'fullscreen-ad',
  'modal-ad',
  'notification-ad',
  'story-ad',
  'article-ad',
  'in-article-ad',
  'mid-article-ad',
  'video-ad',
  'player-ad',
  'outstream-ad',
  'instream-ad',
  'preroll-ad',
  'top-ad',
  'bottom-ad',
  'side-ad',
  'google-ad',
  'sponsored-ad',
  'text-ad',
  'mobile-ad',
];

// Same idea for ids, which are a single token: exact, plural, or followed by
// "-" or "_".
const AD_ID_TOKENS: readonly string[] = [
  'ad-container',
  'ad-wrapper',
  'ad-banner',
  'ad-slot',
  'ad-unit',
  'ad-leaderboard',
  'ad-sidebar',
  'ads-wrapper',
  'banner-ad',
  'sidebar-ad',
  'google-ad',
  'display-ad',
  'sticky-ad',
  'floating-ad',
  'inline-ad',
  'story-ad',
  'article-ad',
  'video-ad',
  'player-ad',
  'interstitial-ad',
  'overlay-ad',
  'notification-ad',
  'top-ad',
  'bottom-ad',
  'side-ad',
];

// Exact class tokens: bare words, camelCase variants and fixed ad sizes.
// camelCase tokens get no prefix form because CSS cannot express "followed
// by an upper-case letter", and a prefix form would match "topAdd".
const AD_EXACT_CLASSES: readonly string[] = [
  'ad',
  'ads',
  'advert',
  'adverts',
  'advertisement',
  'advertising',
  'advertisment',
  'adbox',
  'adsbox',
  'sponsored',
  'videoAd',
  'videoAds',
  'videoAdContainer',
  'videoAdWrapper',
  'videoAdPlayer',
  'videoAdOverlay',
  'topAd',
  'topAdContainer',
  'bottomAd',
  'sideAd',
  'stickyAd',
  'stickyAdContainer',
  'floatingAd',
  'adOverlay',
  'adSlot',
  'adUnit',
  'adContainer',
  'adWrapper',
  'adBanner',
  'adBox',
  'adLabel',
  'adsContainer',
  'adsWrapper',
  'displayAd',
  'nativeAd',
  'bannerAd',
  'sidebarAd',
  'inArticleAd',
  'ad-300x250',
  'ad-728x90',
  'ad-160x600',
  'ad-320x50',
  'ad-970x250',
  'ad-970x90',
  'ad-300x600',
  'ad-250x250',
  'billboard-ad',
  'leaderboard-ad',
  'rectangle-ad',
  'skyscraper-ad',
];

// Selectors that are specific enough on their own: vendor markup, data
// attributes, ad-network iframes and player ad states.
const STATIC_SELECTORS: readonly string[] = [
  // Google Ads / GPT
  'ins.adsbygoogle',
  '.adsbygoogle',
  '[id^="google_ads_"]',
  '[id^="div-gpt-ad"]',
  '[id*="google_ads_iframe"]',
  'div[class*="gpt-ad"]',
  'div[class*="gpt_ad"]',
  '[data-ad-client]',
  '[data-ad-slot]',
  '[data-ad-format]',
  '[data-ad-type="video"]',
  '[data-google-query-id]',
  // Ad-network iframes
  'iframe[src*="doubleclick.net"]',
  'iframe[src*="googlesyndication.com"]',
  'iframe[src*="googleadservices.com"]',
  'iframe[src*="amazon-adsystem.com"]',
  'iframe[src*="adnxs.com"]',
  'iframe[src*="taboola.com"]',
  'iframe[src*="outbrain.com"]',
  'iframe[src*="criteo."]',
  'iframe[src*="adform."]',
  'iframe[src*="serving-sys.com"]',
  'iframe[src*="casalemedia.com"]',
  'iframe[src*="pubmatic.com"]',
  'iframe[src*="rubiconproject.com"]',
  'iframe[src*="openx.net"]',
  'iframe[src*="imasdk.googleapis.com"]',
  'iframe[src*="adserver"]',
  'iframe[id*="google_ads"]',
  'iframe[name*="google_ads"]',
  // Taboola / Outbrain / MGID / Revive
  '.trc_rbox_container',
  '.trc_related_container',
  '.trc_spotlight_widget',
  '.OUTBRAIN',
  '[data-widget-id*="taboola"]',
  '[id^="taboola-"]',
  '.ob-widget',
  '.ob-smartfeed-wrapper',
  '.ob-widget-section',
  '[data-outbrain-widget]',
  '[data-revive-id]',
  '.mgbox',
  '[id^="mgid_"]',
  // Labels
  '[class*="advertisement"]',
  '[id*="advertisement"]',
  '[class*="_advertisement"]',
  '[class*="_adunit"]',
  '[class*="sponsored-content"]',
  '[class*="sponsored-post"]',
  '[class*="promoted-content"]',
  '[id*="sponsored-content"]',
  '[aria-label="advertisement" i]',
  '[aria-label="Ads" i]',
  '[aria-label="Sponsored" i]',
  '[aria-label*="Advertisement"]',
  // Social tracking widgets
  '.addthis_toolbox',
  '.sharethis-inline-share-buttons',
  // Video player ad states
  '.ad-showing',
  '.vjs-ad-playing',
  '[class*="vjs-ad-"]',
  '.jwplayer.jw-state-advertising',
  '.ima-ad-container',
  '.ima-container',
  '[class*="ima-countdown"]',
  '.ytp-ad-overlay-container',
  '.ytp-ad-text',
  '.ytp-ad-preview-container',
  '[class*="preroll"]',
  '[class*="pre-roll"]',
  '[class*="midroll"]',
  '[class*="postroll"]',
  '[class*="post-roll"]',
  // Outstream video vendors
  '[class*="vdo-ai"]',
  '[id*="vdo-ai"]',
  '[class*="primis-"]',
  '[id*="primis-"]',
  '[class*="connatix-"]',
  '[id*="connatix-"]',
  // MediaVine / AdThrive / Ezoic
  '[id^="adhesion"]',
  '[class*="adhesion"]',
  '[data-freestar]',
  '[class*="adthrive"]',
  '[class*="mediavine"]',
  '[id*="ezoic-pub-ad"]',
  // Colombia / clmbtech (Indian ad network)
  '[id*="clmb-"]',
  '[id*="clmb_"]',
  '[class*="clmb-"]',
  '[class*="clmb_"]',
];

function underscoreSpelling(token: string): string | null {
  return token.indexOf('-') === -1 ? null : token.replace(/-/g, '_');
}

function classSelectorsFor(token: string): string[] {
  const out = [
    `[class~="${token}"]`,
    `[class~="${token}s"]`,
    `[class^="${token}-"]`,
    `[class*=" ${token}-"]`,
  ];
  const underscored = underscoreSpelling(token);
  if (underscored) {
    out.push(`[class~="${underscored}"]`, `[class~="${underscored}s"]`);
  }
  return out;
}

function idSelectorsFor(token: string): string[] {
  const out = [`[id="${token}"]`, `[id="${token}s"]`, `[id^="${token}-"]`, `[id^="${token}_"]`];
  const underscored = underscoreSpelling(token);
  if (underscored) {
    out.push(`[id="${underscored}"]`, `[id="${underscored}s"]`);
  }
  return out;
}

function buildCosmeticSelectors(): string[] {
  const selectors: string[] = [...STATIC_SELECTORS];
  for (const cls of AD_EXACT_CLASSES) selectors.push(`[class~="${cls}"]`);
  for (const token of AD_CLASS_TOKENS) selectors.push(...classSelectorsFor(token));
  for (const token of AD_ID_TOKENS) selectors.push(...idSelectorsFor(token));
  return Array.from(new Set(selectors));
}

/** Individual selectors, exposed for the compatibility test harness. */
export const COSMETIC_FILTER_SELECTORS: readonly string[] = buildCosmeticSelectors();

/** Stylesheet injected into pages via webContents.insertCSS. */
export const COSMETIC_FILTER_CSS = `${COSMETIC_FILTER_SELECTORS.join(',\n')} {
  display: none !important;
  height: 0 !important;
  min-height: 0 !important;
  max-height: 0 !important;
  overflow: hidden !important;
  pointer-events: none !important;
}
`;

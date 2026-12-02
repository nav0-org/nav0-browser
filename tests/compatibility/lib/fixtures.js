'use strict';

/**
 * Local fixture server for the compatibility tests.
 *
 * Nav0 treats anything that is not an http(s) URL, a localhost address or a
 * domain-shaped string as a search query, and it bounces `data:` navigations
 * straight back, so the tests cannot probe `about:blank` or `data:` pages.
 * These fixtures are served over plain HTTP on the loopback interface, which
 * Nav0 loads directly with the normal web-content preload and session.
 *
 * The pages double as an offline self-test for the harness: real ad markup
 * next to look-alike content, a first-party asset under an ad-like path, a
 * third-party ad script, a fake challenge interstitial, a blank page and a
 * 404. Expected verdicts are listed in SMOKE_EXPECTATIONS.
 */

const http = require('http');

const LONG_TEXT = Array.from(
  { length: 12 },
  (_, i) => `Paragraph ${i + 1}: this is ordinary page content that must stay visible.`
).join(' ');

function page(title, body, extraHead = '') {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${extraHead}</head><body>${body}</body></html>`;
}

const ROUTES = {
  '/blank.html': {
    body: page('blank', '<p>Nav0 compatibility fixture: blank page.</p>'),
  },
  '/ima.html': {
    body: page(
      'ima-probe',
      '<p>IMA probe page.</p>',
      '<script src="https://imasdk.googleapis.com/js/sdkloader/ima3.js" ' +
        'onload="window.__imaLoad=1" onerror="window.__imaLoad=0"></script>'
    ),
  },
  '/ok.html': {
    body: page('ok', `<main><h1>Ordinary page</h1><p>${LONG_TEXT}</p></main>`),
  },
  // Real ad units next to content whose class names merely contain "ad".
  '/ads.html': {
    body: page(
      'ads',
      `<main>
        <h1>Shop</h1>
        <div class="sticky-ad">Advertisement</div>
        <ins class="adsbygoogle" data-ad-client="ca-pub-0">ad</ins>
        <div id="div-gpt-ad-123">gpt</div>
        <div class="sticky-add-to-cart">
          <p>${LONG_TEXT}</p>
          <button>Add to cart</button><button>Buy now</button><button>Wishlist</button>
          <button>Compare</button><button>Share</button>
        </div>
        <section class="headbox"><p>${LONG_TEXT}</p></section>
        <div class="load-overlay"><p>${LONG_TEXT}</p></div>
        <nav class="history-admin"><a href="#a">A</a><a href="#b">B</a><a href="#c">C</a><a href="#d">D</a><a href="#e">E</a></nav>
      </main>`
    ),
  },
  // First-party asset under an ad-looking path, plus a third-party ad script.
  // The page is served from http://localhost:PORT and the third-party script
  // from http://127.0.0.1:PORT, which the ad blocker sees as another site.
  '/banner.html': {
    body: (ctx) =>
      page(
        'banner',
        `<main><h1>Banner page</h1><p>${LONG_TEXT}</p>
          <img src="/images/banner/hero.png" alt="hero" width="10" height="10">
          <script src="/tracking/first-party.js"></script>
          <script src="${ctx.altBaseUrl}/ads/third-party.js"></script>
        </main>`
      ),
  },
  '/blocked.html': {
    status: 403,
    body: page(
      'Just a moment...',
      '<p>Checking your browser before accessing the site.</p><p>ID: 00000000-0000</p>'
    ),
  },
  '/blank-page.html': {
    body: page('empty', ''),
  },
  '/images/banner/hero.png': {
    type: 'image/png',
    body: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    ),
  },
  '/tracking/first-party.js': { type: 'application/javascript', body: 'window.__firstParty=1;' },
  '/ads/third-party.js': { type: 'application/javascript', body: 'window.__thirdParty=1;' },
};

async function startFixtureServer() {
  const ctx = { baseUrl: '', altBaseUrl: '' };
  const server = http.createServer((req, res) => {
    const route = ROUTES[new URL(req.url, 'http://x').pathname];
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end(page('not found', '<p>Not found</p>'));
      return;
    }
    const body = typeof route.body === 'function' ? route.body(ctx) : route.body;
    res.writeHead(route.status || 200, {
      'Content-Type': route.type || 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  ctx.baseUrl = `http://localhost:${port}`;
  ctx.altBaseUrl = `http://127.0.0.1:${port}`;
  return {
    port,
    baseUrl: ctx.baseUrl,
    altBaseUrl: ctx.altBaseUrl,
    url: (p) => ctx.baseUrl + p,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Expected harness verdicts for the smoke pages, keyed by path. */
const SMOKE_EXPECTATIONS = {
  '/ok.html': { verdict: 'ok' },
  '/ads.html': { verdict: 'ok', minCosmeticTotal: 3, cosmeticContentLike: 0 },
  '/banner.html': { verdict: 'ok', firstPartyBlocked: 0, blockedRequests: 1 },
  '/blocked.html': { verdict: 'blocked' },
  '/blank-page.html': { verdict: 'blank' },
  '/missing.html': { verdict: 'error' },
};

module.exports = { startFixtureServer, SMOKE_EXPECTATIONS };

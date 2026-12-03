#!/usr/bin/env node
'use strict';

/**
 * Site compatibility test.
 *
 * Drives real Nav0 tabs through every origin in one or more CSV lists and
 * records, per site:
 *   - HTTP status of the final document, final URL, title, load time
 *   - whether a bot-block or challenge page was served, and by which vendor
 *   - which bot-protection vendors are present even when the page loaded
 *   - requests the ad blocker cancelled on the site's own registrable domain
 *     (a first-party block is almost always a false positive)
 *   - elements the cosmetic filter hid that look like content
 *   - uncaught page errors
 *
 * Usage:
 *   node tests/compatibility/site-compat-test.js [options] [list.csv ...]
 *
 * Options:
 *   --workers N       parallel tabs (default 2)
 *   --timeout MS      navigation timeout per site (default 30000)
 *   --settle MS       extra wait after load before probing (default 1500)
 *   --sample N        first N sites per category per list
 *   --limit N         run at most N sites this time (with --resume, works through the list in chunks)
 *   --filter TEXT     only origins containing TEXT
 *   --category TEXT   only categories containing TEXT (case-insensitive)
 *   --out DIR         results directory (default tests/compatibility/results/<timestamp>)
 *   --resume DIR      continue a previous run, skipping origins already recorded
 *   --system-proxy    launch Nav0 with proxyMode=system (sandboxes behind an HTTPS proxy)
 *   --adblock off     launch with the ad blocker disabled (for A/B comparison)
 *   --smoke           run against local fixture pages instead of the lists and check
 *                     the verdicts; a self-test of the harness that needs no internet
 *
 * Default lists: tests/compatibility/sites/*.csv
 *
 * Read the block-page column with the network in mind: from a datacenter IP
 * or through a TLS-terminating proxy, bot-protection vendors block any
 * browser. Run from a residential connection for a meaningful answer there.
 * The first-party-block, cosmetic and page-error columns are valid anywhere.
 */

const fs = require('fs');
const path = require('path');
const {
  launchNav0,
  createTab,
  getCosmeticSelectors,
  seedBrowserSettings,
  registrableDomain,
  log,
  sleep,
} = require('./lib/nav0');
const { startFixtureServer, SMOKE_EXPECTATIONS } = require('./lib/fixtures');

// ─── CLI ────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = {
    workers: 2,
    timeoutMs: 30000,
    settleMs: 1500,
    sample: 0,
    limit: 0,
    filter: '',
    category: '',
    out: '',
    resume: '',
    systemProxy: false,
    adblock: 'on',
    smoke: false,
    lists: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--workers') opts.workers = Math.max(1, parseInt(next(), 10) || 1);
    else if (a === '--timeout') opts.timeoutMs = parseInt(next(), 10) || opts.timeoutMs;
    else if (a === '--settle') opts.settleMs = parseInt(next(), 10) || opts.settleMs;
    else if (a === '--sample') opts.sample = parseInt(next(), 10) || 0;
    else if (a === '--limit') opts.limit = parseInt(next(), 10) || 0;
    else if (a === '--filter') opts.filter = String(next() || '');
    else if (a === '--category') opts.category = String(next() || '').toLowerCase();
    else if (a === '--out') opts.out = String(next() || '');
    else if (a === '--resume') opts.resume = String(next() || '');
    else if (a === '--system-proxy') opts.systemProxy = true;
    else if (a === '--adblock') opts.adblock = String(next() || 'on').toLowerCase();
    else if (a === '--smoke') opts.smoke = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else opts.lists.push(a);
  }
  if (opts.lists.length === 0 && !opts.smoke) {
    const dir = path.join(__dirname, 'sites');
    opts.lists = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.csv'))
      .sort()
      .map((f) => path.join(dir, f));
  }
  return opts;
}

// ─── CSV ────────────────────────────────────────────────────────────────────

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function loadSites(opts) {
  const byOrigin = new Map();
  for (const file of opts.lists) {
    const listName = path.basename(file, '.csv').replace(/^top100-by-category-/, '');
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    const header = rows.shift().map((h) => h.trim());
    const col = (name) => header.indexOf(name);
    const iOrigin = col('origin');
    const iCategory = col('category');
    const iRank = col('rank_in_category');
    if (iOrigin < 0 || iCategory < 0) throw new Error(`${file}: need origin and category columns`);
    const perCategory = new Map();
    for (const r of rows) {
      const origin = (r[iOrigin] || '').trim();
      if (!/^https?:\/\//.test(origin)) continue;
      const category = (r[iCategory] || '').trim();
      const n = (perCategory.get(category) || 0) + 1;
      perCategory.set(category, n);
      if (opts.sample && n > opts.sample) continue;
      const existing = byOrigin.get(origin);
      if (existing) {
        if (!existing.lists.includes(listName)) existing.lists.push(listName);
        continue;
      }
      byOrigin.set(origin, {
        origin,
        category,
        rank: iRank >= 0 ? parseInt(r[iRank], 10) || 0 : 0,
        lists: [listName],
      });
    }
  }
  let sites = Array.from(byOrigin.values());
  if (opts.filter) sites = sites.filter((s) => s.origin.includes(opts.filter));
  if (opts.category) sites = sites.filter((s) => s.category.toLowerCase().includes(opts.category));
  return sites;
}

// ─── Block-page heuristics ──────────────────────────────────────────────────

// [needle, vendor, strength]. Matched against title + visible text (lowercased).
const BLOCK_TEXT = [
  ['unusual activity from your device', 'generic', 'strong'],
  ['request has been blocked', 'generic', 'strong'],
  ['access denied', 'akamai', 'strong'],
  ["you don't have permission to access", 'akamai', 'strong'],
  ['reference #', 'akamai', 'weak'],
  ['just a moment', 'cloudflare', 'strong'],
  ['checking your browser', 'cloudflare', 'strong'],
  ['attention required', 'cloudflare', 'strong'],
  ['error 1020', 'cloudflare', 'strong'],
  ['enable javascript and cookies to continue', 'cloudflare', 'strong'],
  ['verify you are human', 'generic', 'strong'],
  ['are you a robot', 'generic', 'strong'],
  ['are you a human', 'generic', 'strong'],
  ['pardon our interruption', 'imperva', 'strong'],
  ['incapsula', 'imperva', 'strong'],
  ['request unsuccessful', 'imperva', 'strong'],
  ['bot detected', 'generic', 'strong'],
  ['automated access', 'generic', 'strong'],
  ['automated (bot) activity', 'generic', 'strong'],
  ['datadome', 'datadome', 'strong'],
  ['human verification', 'perimeterx', 'strong'],
  ['press & hold', 'perimeterx', 'strong'],
  ['captcha', 'generic', 'weak'],
  ['too many requests', 'generic', 'weak'],
  ['forbidden', 'generic', 'weak'],
];

// Elements that only exist on an interstitial. Must be visible to count.
const HARD_CHALLENGE_SELECTORS = [
  ['#px-captcha', 'perimeterx'],
  ['iframe[src*="captcha-delivery.com"]', 'datadome'],
  ['#challenge-form', 'cloudflare'],
  ['#cf-wrapper', 'cloudflare'],
  ['#challenge-running', 'cloudflare'],
  ['#sec-container', 'aws-waf'],
  ['iframe[src*="_Incapsula_Resource"]', 'imperva'],
  ['#main-iframe[src*="Incapsula"]', 'imperva'],
];

// Widgets that can legitimately sit on a login form. Informational only.
const WIDGET_SELECTORS = [
  ['iframe[src*="recaptcha/api2/bframe"]', 'recaptcha'],
  ['iframe[src*="recaptcha/enterprise/bframe"]', 'recaptcha'],
  ['iframe[src*="hcaptcha.com"]', 'hcaptcha'],
  ['iframe[src*="challenges.cloudflare.com"]', 'turnstile'],
  ['.cf-turnstile', 'turnstile'],
];

// Runs inside the page. Keep it dependency-free and defensive.
function pageProbe(selectors, blockText, hardSelectors, widgetSelectors) {
  const out = {
    url: location.href,
    title: String(document.title || '').slice(0, 150),
    readyState: document.readyState,
    textLen: 0,
    textMatches: [],
    hardChallenge: [],
    widgets: [],
    vendors: [],
    cosmetic: { total: 0, contentLike: [] },
  };
  const body = document.body;
  const raw = body ? body.innerText || body.textContent || '' : '';
  const text = raw.replace(/\s+/g, ' ').trim();
  out.textLen = text.length;
  const haystack = (document.title + ' ' + text.slice(0, 20000)).toLowerCase();
  for (const [needle, vendor, strength] of blockText) {
    if (haystack.indexOf(needle) !== -1) out.textMatches.push({ needle, vendor, strength });
  }
  const visible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 40 && r.height > 40 && cs.visibility !== 'hidden' && cs.display !== 'none';
    } catch {
      return false;
    }
  };
  for (const [sel, vendor] of hardSelectors) {
    try {
      const el = document.querySelector(sel);
      if (el && visible(el)) out.hardChallenge.push({ selector: sel, vendor });
    } catch {
      /* invalid selector */
    }
  }
  for (const [sel, vendor] of widgetSelectors) {
    try {
      const el = document.querySelector(sel);
      if (el) out.widgets.push({ selector: sel, vendor, visible: visible(el) });
    } catch {
      /* invalid selector */
    }
  }
  const vendors = new Set();
  for (const s of Array.from(document.scripts)) {
    const src = s.src || '';
    if (!src) continue;
    if (/captcha-delivery\.com|js\.datadome\.co/.test(src)) vendors.add('datadome');
    else if (/px-cdn\.net|px-cloud\.net|perimeterx/.test(src)) vendors.add('perimeterx');
    else if (/\/akam\/|\/_bm\/|akamaihd\.net\/.*bm/.test(src)) vendors.add('akamai');
    else if (/cdn-cgi\/challenge-platform|challenges\.cloudflare\.com/.test(src))
      vendors.add('cloudflare');
    else if (/kasada|kpsdk/.test(src)) vendors.add('kasada');
    else if (/awswaf/.test(src)) vendors.add('aws-waf');
    else if (/hcaptcha\.com/.test(src)) vendors.add('hcaptcha');
    else if (/recaptcha/.test(src)) vendors.add('recaptcha');
    else if (/shieldsquare|radware/.test(src)) vendors.add('radware');
  }
  out.vendors = Array.from(vendors);

  if (selectors && selectors.length) {
    let els = [];
    try {
      els = Array.from(document.querySelectorAll(selectors.join(',')));
    } catch (err) {
      out.cosmetic.error = String(err).slice(0, 120);
    }
    out.cosmetic.total = els.length;
    for (const el of els) {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const interactive = el.querySelectorAll(
        'a,button,input,select,textarea,form,video,img'
      ).length;
      if (t.length > 150 || interactive > 4) {
        let matched = null;
        for (const sel of selectors) {
          try {
            if (el.matches(sel)) {
              matched = sel;
              break;
            }
          } catch {
            /* ignore */
          }
        }
        out.cosmetic.contentLike.push({
          tag: el.tagName.toLowerCase(),
          id: String(el.id || '').slice(0, 60),
          className: (typeof el.className === 'string' ? el.className : '').slice(0, 120),
          textLen: t.length,
          interactive,
          sample: t.slice(0, 100),
          selector: matched,
        });
        if (out.cosmetic.contentLike.length >= 8) break;
      }
    }
  }
  return out;
}

function classifyNavError(message) {
  if (/ERR_NAME_NOT_RESOLVED/.test(message)) return 'dns';
  if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY/.test(message)) return 'proxy';
  if (/ERR_CERT|ERR_SSL/.test(message)) return 'tls';
  if (/ERR_CONNECTION|ERR_TIMED_OUT|ERR_ADDRESS/.test(message)) return 'network';
  if (/ERR_BLOCKED_BY_CLIENT/.test(message)) return 'adblock-mainframe';
  if (/ERR_ABORTED/.test(message)) return 'aborted';
  if (/ERR_TOO_MANY_REDIRECTS/.test(message)) return 'redirect-loop';
  if (/Navigation timeout/i.test(message)) return 'timeout';
  return 'other';
}

function verdictFor(rec) {
  if (rec.navError && rec.textLen < 200) return 'error';
  const s = rec.status;
  const blockish = s === 403 || s === 429 || s === 451 || s === 503;
  const strongText = (rec.textMatches || []).some((m) => m.strength === 'strong');
  const anyText = (rec.textMatches || []).length > 0;
  if ((rec.hardChallenge || []).length > 0) return 'blocked';
  if (blockish && (anyText || rec.textLen < 3000)) return 'blocked';
  if (strongText && rec.textLen < 3000) return 'blocked';
  if (rec.timedOut && rec.textLen < 200) return 'error';
  if (s && s >= 400) return 'error';
  if (rec.textLen < 40) return 'blank';
  if ((rec.firstPartyBlocked || []).length > 0 || (rec.cosmeticContentLike || []).length > 0) {
    return 'suspect';
  }
  return 'ok';
}

// ─── Per-site driver ────────────────────────────────────────────────────────

async function testSite(page, site, ctx) {
  const started = Date.now();
  const rec = {
    origin: site.origin,
    category: site.category,
    lists: site.lists,
    startedAt: new Date(started).toISOString(),
    status: null,
    finalUrl: null,
    title: '',
    loadMs: 0,
    timedOut: false,
    navError: null,
    navErrorClass: null,
    textLen: 0,
    textMatches: [],
    hardChallenge: [],
    widgets: [],
    vendors: [],
    blockedRequests: 0,
    firstPartyBlocked: [],
    thirdPartyBlockedSample: [],
    cosmeticTotal: 0,
    cosmeticContentLike: [],
    pageErrors: [],
  };

  const blocked = [];
  const onRequestFailed = (req) => {
    const failure = req.failure();
    if (failure && failure.errorText === 'net::ERR_BLOCKED_BY_CLIENT') {
      blocked.push({ url: req.url(), type: req.resourceType() });
    }
  };
  const onResponse = (res) => {
    try {
      const req = res.request();
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
        rec.status = res.status();
        rec.finalUrl = res.url();
      }
    } catch {
      /* frame gone */
    }
  };
  const onPageError = (err) => {
    if (rec.pageErrors.length < 5) {
      rec.pageErrors.push(String((err && err.message) || err).slice(0, 200));
    }
  };
  const onDialog = (dialog) => dialog.dismiss().catch(() => {});
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);
  page.on('pageerror', onPageError);
  page.on('dialog', onDialog);

  try {
    try {
      const resp = await page.goto(site.origin, { waitUntil: 'load', timeout: ctx.timeoutMs });
      if (resp) {
        rec.status = resp.status();
        rec.finalUrl = resp.url();
      }
    } catch (err) {
      const msg = String((err && err.message) || err).split('\n')[0];
      if (/Navigation timeout/i.test(msg)) {
        rec.timedOut = true;
      } else {
        rec.navError = msg.slice(0, 200);
        rec.navErrorClass = classifyNavError(msg);
      }
    }
    await sleep(ctx.settleMs);
    rec.loadMs = Date.now() - started;

    let probe = null;
    try {
      probe = await Promise.race([
        page.evaluate(
          pageProbe,
          ctx.selectors,
          BLOCK_TEXT,
          HARD_CHALLENGE_SELECTORS,
          WIDGET_SELECTORS
        ),
        sleep(20000).then(() => null),
      ]);
    } catch (err) {
      rec.probeError = String((err && err.message) || err).slice(0, 160);
    }
    if (probe) {
      rec.finalUrl = rec.finalUrl || probe.url;
      rec.title = probe.title;
      rec.textLen = probe.textLen;
      rec.textMatches = probe.textMatches;
      rec.hardChallenge = probe.hardChallenge;
      rec.widgets = probe.widgets;
      rec.vendors = probe.vendors;
      rec.cosmeticTotal = probe.cosmetic.total;
      rec.cosmeticContentLike = probe.cosmetic.contentLike;
      if (probe.cosmetic.error) rec.cosmeticError = probe.cosmetic.error;
    }

    const siteDomain = registrableDomain(new URL(rec.finalUrl || site.origin).hostname);
    rec.blockedRequests = blocked.length;
    const third = [];
    for (const b of blocked) {
      let host = '';
      try {
        host = new URL(b.url).hostname;
      } catch {
        continue;
      }
      if (registrableDomain(host) === siteDomain) {
        if (rec.firstPartyBlocked.length < 10) rec.firstPartyBlocked.push(b);
      } else if (third.length < 5) {
        third.push(b.url.slice(0, 140));
      }
    }
    rec.thirdPartyBlockedSample = third;
  } finally {
    page.off('requestfailed', onRequestFailed);
    page.off('response', onResponse);
    page.off('pageerror', onPageError);
    page.off('dialog', onDialog);
  }

  rec.verdict = verdictFor(rec);
  return rec;
}

// ─── Report ─────────────────────────────────────────────────────────────────

function summarize(records, meta) {
  const verdicts = ['ok', 'suspect', 'blocked', 'blank', 'error'];
  const total = records.length;
  const count = (list, v) => list.filter((r) => r.verdict === v).length;
  const byCategory = new Map();
  for (const r of records) {
    if (!byCategory.has(r.category)) byCategory.set(r.category, []);
    byCategory.get(r.category).push(r);
  }

  const lines = [];
  lines.push('# Nav0 site compatibility report');
  lines.push('');
  lines.push(`Run: ${meta.startedAt} to ${meta.finishedAt}  `);
  lines.push(`Lists: ${meta.lists.map((l) => path.basename(l)).join(', ')}  `);
  lines.push(`Sites tested: ${total}  `);
  lines.push(
    `Ad blocker: ${meta.adblock}  Workers: ${meta.workers}  Timeout: ${meta.timeoutMs} ms  `
  );
  if (meta.systemProxy) {
    lines.push('');
    lines.push(
      '> This run went through an HTTPS proxy from a non-residential IP. Treat the "blocked" ' +
        'column as a list of sites with bot protection, not as a verdict on Nav0: those vendors ' +
        'block every browser from such a network. Re-run from a home connection for that column.'
    );
  }
  lines.push('');
  lines.push('## Totals');
  lines.push('');
  lines.push('| Verdict | Count | Share |');
  lines.push('|---|---:|---:|');
  for (const v of verdicts) {
    const n = count(records, v);
    lines.push(`| ${v} | ${n} | ${total ? ((100 * n) / total).toFixed(1) : '0.0'}% |`);
  }
  lines.push('');
  lines.push(
    'Verdicts: ok = loaded with no findings. suspect = loaded, but the ad blocker cancelled a first-party request or hid a content-like element (details below). blocked = a bot-block or challenge page was served. blank = 2xx but almost no visible text. error = navigation failed or the server answered 4xx/5xx.'
  );
  lines.push('');

  lines.push('## By category');
  lines.push('');
  lines.push('| Category | Sites | ok | suspect | blocked | blank | error |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|');
  for (const [cat, list] of Array.from(byCategory.entries()).sort()) {
    lines.push(
      `| ${cat} | ${list.length} | ${count(list, 'ok')} | ${count(list, 'suspect')} | ${count(
        list,
        'blocked'
      )} | ${count(list, 'blank')} | ${count(list, 'error')} |`
    );
  }
  lines.push('');

  const fp = records.filter((r) => r.firstPartyBlocked.length > 0);
  lines.push(`## First-party requests cancelled by the ad blocker (${fp.length} sites)`);
  lines.push('');
  lines.push(
    "Each entry is a request to the site's own registrable domain that the ad blocker cancelled. These are the most likely real breakages and the first thing to fix."
  );
  lines.push('');
  for (const r of fp) {
    lines.push(`- ${r.origin} (${r.category})`);
    for (const b of r.firstPartyBlocked.slice(0, 5))
      lines.push(`  - ${b.type}: ${b.url.slice(0, 160)}`);
  }
  lines.push('');

  const cos = records.filter((r) => r.cosmeticContentLike.length > 0);
  lines.push(`## Content-like elements hidden by the cosmetic filter (${cos.length} sites)`);
  lines.push('');
  lines.push(
    'Elements matched by the cosmetic CSS that carry a lot of text or many interactive children. Some are real ad units (sponsored product rails, native ad feeds); the rest are selector false positives.'
  );
  lines.push('');
  for (const r of cos) {
    lines.push(`- ${r.origin} (${r.category})`);
    for (const c of r.cosmeticContentLike.slice(0, 4)) {
      const ident = `${c.tag}${c.id ? '#' + c.id : ''}${c.className ? '.' + c.className.split(/\s+/).slice(0, 3).join('.') : ''}`;
      lines.push(
        `  - ${ident} matched \`${c.selector}\` (text ${c.textLen}, interactive ${c.interactive}): "${c.sample.replace(/"/g, "'")}"`
      );
    }
  }
  lines.push('');

  const blockedRecs = records.filter((r) => r.verdict === 'blocked');
  lines.push(`## Block or challenge pages (${blockedRecs.length} sites)`);
  lines.push('');
  lines.push('| Site | Category | Status | Vendor signals | Evidence |');
  lines.push('|---|---|---:|---|---|');
  for (const r of blockedRecs) {
    const vendors = new Set([
      ...r.vendors,
      ...r.hardChallenge.map((h) => h.vendor),
      ...r.textMatches.map((m) => m.vendor).filter((v) => v !== 'generic'),
    ]);
    const evidence = [
      ...r.hardChallenge.map((h) => h.selector),
      ...r.textMatches.slice(0, 2).map((m) => `"${m.needle}"`),
    ].join(', ');
    lines.push(
      `| ${r.origin} | ${r.category} | ${r.status ?? ''} | ${Array.from(vendors).join(', ')} | ${evidence} |`
    );
  }
  lines.push('');

  const protectedOk = records.filter((r) => r.verdict !== 'blocked' && r.vendors.length > 0);
  lines.push(`## Loaded fine despite bot protection (${protectedOk.length} sites)`);
  lines.push('');
  const vendorCounts = new Map();
  for (const r of protectedOk)
    for (const v of r.vendors) vendorCounts.set(v, (vendorCounts.get(v) || 0) + 1);
  lines.push(
    Array.from(vendorCounts.entries())
      .map(([v, n]) => `${v}: ${n}`)
      .join(', ') || 'none'
  );
  lines.push('');

  const blank = records.filter((r) => r.verdict === 'blank');
  lines.push(`## Blank pages (${blank.length} sites)`);
  lines.push('');
  for (const r of blank)
    lines.push(
      `- ${r.origin} (${r.category}) status ${r.status ?? ''} text ${r.textLen}${r.pageErrors.length ? ' first error: ' + r.pageErrors[0] : ''}`
    );
  lines.push('');

  const errors = records.filter((r) => r.verdict === 'error');
  const errClasses = new Map();
  for (const r of errors) {
    const k = r.navErrorClass || (r.timedOut ? 'timeout' : r.status ? `http ${r.status}` : 'other');
    errClasses.set(k, (errClasses.get(k) || 0) + 1);
  }
  lines.push(`## Errors (${errors.length} sites)`);
  lines.push('');
  lines.push(
    Array.from(errClasses.entries())
      .map(([k, n]) => `${k}: ${n}`)
      .join(', ') || 'none'
  );
  lines.push('');
  for (const r of errors.slice(0, 200)) {
    lines.push(
      `- ${r.origin} (${r.category}) ${r.navErrorClass || ''} ${r.status || ''} ${r.navError || (r.timedOut ? 'timeout' : '')}`.trim()
    );
  }
  if (errors.length > 200) lines.push(`- ... ${errors.length - 200} more in results.jsonl`);
  lines.push('');

  return {
    markdown: lines.join('\n'),
    summary: {
      total,
      verdicts: Object.fromEntries(verdicts.map((v) => [v, count(records, v)])),
      firstPartyBlockedSites: fp.length,
      cosmeticContentLikeSites: cos.length,
      blockedSites: blockedRecs.length,
      byCategory: Object.fromEntries(
        Array.from(byCategory.entries()).map(([c, l]) => [
          c,
          Object.fromEntries(verdicts.map((v) => [v, count(l, v)])),
        ])
      ),
    },
  };
}

// ─── Run ────────────────────────────────────────────────────────────────────

async function run(opts) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = opts.resume || opts.out || path.join(__dirname, 'results', stamp);
  fs.mkdirSync(outDir, { recursive: true });
  const jsonlPath = path.join(outDir, 'results.jsonl');

  // Local pages: worker tabs park on one (Nav0 would turn about:blank into a
  // web search), and in --smoke mode they are the sites under test.
  const fixtures = await startFixtureServer();
  if (opts.smoke) {
    const csv = ['category,rank_in_category,origin']
      .concat(Object.keys(SMOKE_EXPECTATIONS).map((p, i) => `Smoke,${i + 1},${fixtures.url(p)}`))
      .join('\n');
    const smokeList = path.join(outDir, 'smoke-sites.csv');
    fs.writeFileSync(smokeList, csv + '\n');
    opts.lists = [smokeList];
  }
  const sites = loadSites(opts);

  const done = new Set();
  if (opts.resume && fs.existsSync(jsonlPath)) {
    for (const line of fs.readFileSync(jsonlPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        done.add(JSON.parse(line).origin);
      } catch {
        /* skip bad line */
      }
    }
  }
  let queue = sites.filter((s) => !done.has(s.origin));
  if (opts.limit) queue = queue.slice(0, opts.limit);
  log(
    `${sites.length} unique origins from ${opts.lists.length} list(s); ${queue.length} to run; results in ${outDir}`
  );

  const seeded = {
    popupPolicy: 'block',
  };
  if (opts.systemProxy) seeded.proxyMode = 'system';
  if (opts.adblock === 'off') seeded.adBlockerEnabled = false;
  const restoreSettings = seedBrowserSettings(seeded);
  const cleanup = () => {
    try {
      restoreSettings();
    } catch {
      /* ignore */
    }
  };
  process.on('exit', cleanup);
  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });

  const meta = {
    startedAt: new Date().toISOString(),
    lists: opts.lists,
    workers: opts.workers,
    timeoutMs: opts.timeoutMs,
    settleMs: opts.settleMs,
    adblock: opts.adblock,
    systemProxy: opts.systemProxy,
    seededSettings: seeded,
    platform: `${process.platform} ${process.arch}`,
  };
  fs.writeFileSync(path.join(outDir, 'run-meta.json'), JSON.stringify(meta, null, 2));

  const nav0 = await launchNav0();
  const out = fs.createWriteStream(jsonlPath, { flags: 'a' });
  let index = 0;
  let completed = 0;
  const records = [];

  try {
    const selectors = opts.adblock === 'off' ? [] : await getCosmeticSelectors(nav0);
    log(`Cosmetic selectors: ${selectors.length}`);
    const ctx = { selectors, timeoutMs: opts.timeoutMs, settleMs: opts.settleMs };

    const parkUrl = fixtures.url('/blank.html');
    const worker = async (id) => {
      let page = await createTab(nav0, parkUrl);
      for (;;) {
        const i = index++;
        if (i >= queue.length) break;
        const site = queue[i];
        let rec;
        try {
          rec = await testSite(page, site, ctx);
        } catch (err) {
          const msg = String((err && err.message) || err);
          rec = {
            origin: site.origin,
            category: site.category,
            lists: site.lists,
            navError: msg.slice(0, 200),
            navErrorClass: 'harness',
            verdict: 'error',
            textLen: 0,
            firstPartyBlocked: [],
            cosmeticContentLike: [],
            textMatches: [],
            hardChallenge: [],
            widgets: [],
            vendors: [],
            pageErrors: [],
          };
          if (/Target closed|Session closed|detached|crashed/i.test(msg)) {
            log(`worker ${id}: tab lost (${msg.slice(0, 80)}), opening a new one`);
            try {
              page = await createTab(nav0, parkUrl);
            } catch (e2) {
              log(`worker ${id}: could not reopen tab: ${e2.message}`);
              break;
            }
          }
        }
        records.push(rec);
        out.write(JSON.stringify(rec) + '\n');
        completed++;
        log(
          `[${completed}/${queue.length}] ${rec.verdict.padEnd(7)} ${String(rec.status ?? '').padStart(3)} ${(
            (rec.loadMs || 0) / 1000
          ).toFixed(1)}s ${rec.origin}${rec.navErrorClass ? ' (' + rec.navErrorClass + ')' : ''}`
        );
      }
      try {
        await page.goto(parkUrl, { timeout: 5000 });
      } catch {
        /* ignore */
      }
    };

    await Promise.all(Array.from({ length: opts.workers }, (_, i) => worker(i + 1)));
  } finally {
    out.end();
    nav0.kill();
    await fixtures.close();
    await sleep(2000);
  }

  // Fold in earlier results when resuming so the report covers the whole run.
  const all = [];
  for (const line of fs.readFileSync(jsonlPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      all.push(JSON.parse(line));
    } catch {
      /* skip */
    }
  }
  meta.finishedAt = new Date().toISOString();
  const { markdown, summary } = summarize(all, meta);
  fs.writeFileSync(path.join(outDir, 'report.md'), markdown);
  fs.writeFileSync(
    path.join(outDir, 'summary.json'),
    JSON.stringify({ meta, ...summary }, null, 2)
  );
  log(`Done. ${all.length} sites. Report: ${path.join(outDir, 'report.md')}`);
  console.log(JSON.stringify(summary.verdicts));
  return { records: all, summary, outDir, fixturesBaseUrl: fixtures.baseUrl };
}

/** Compare smoke-run records against SMOKE_EXPECTATIONS. Returns failure count. */
function checkSmoke(result) {
  let failures = 0;
  console.log('\nSmoke expectations:');
  for (const [p, expect] of Object.entries(SMOKE_EXPECTATIONS)) {
    const rec = result.records.find((r) => r.origin.endsWith(p));
    const problems = [];
    if (!rec) problems.push('no record');
    else {
      if (rec.verdict !== expect.verdict)
        problems.push(`verdict ${rec.verdict} != ${expect.verdict}`);
      if (
        expect.minCosmeticTotal !== undefined &&
        (rec.cosmeticTotal || 0) < expect.minCosmeticTotal
      )
        problems.push(`cosmeticTotal ${rec.cosmeticTotal} < ${expect.minCosmeticTotal}`);
      if (
        expect.cosmeticContentLike !== undefined &&
        rec.cosmeticContentLike.length !== expect.cosmeticContentLike
      )
        problems.push(
          `content-like hits ${rec.cosmeticContentLike.length}: ${rec.cosmeticContentLike
            .map((c) => `${c.tag}.${c.className} via ${c.selector}`)
            .join('; ')}`
        );
      if (
        expect.firstPartyBlocked !== undefined &&
        rec.firstPartyBlocked.length !== expect.firstPartyBlocked
      )
        problems.push(`first-party blocked ${rec.firstPartyBlocked.map((b) => b.url).join(', ')}`);
      if (expect.blockedRequests !== undefined && rec.blockedRequests !== expect.blockedRequests)
        problems.push(`blockedRequests ${rec.blockedRequests} != ${expect.blockedRequests}`);
    }
    if (problems.length) failures++;
    console.log(
      `  ${problems.length ? 'FAIL' : 'PASS'}  ${p}${problems.length ? ' (' + problems.join('; ') + ')' : ''}`
    );
  }
  return failures;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.smoke) {
    opts.timeoutMs = Math.min(opts.timeoutMs, 15000);
    opts.settleMs = Math.min(opts.settleMs, 800);
  }
  const result = await run(opts);
  if (opts.smoke) {
    const failures = checkSmoke(result);
    console.log(failures === 0 ? '\nSmoke: PASS' : `\nSmoke: FAIL (${failures})`);
    process.exit(failures === 0 ? 0 : 1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    log(`Fatal: ${err && err.stack ? err.stack : err}`);
    process.exit(2);
  });
}

module.exports = { run, parseArgs, loadSites, verdictFor, summarize };

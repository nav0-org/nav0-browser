#!/usr/bin/env node
'use strict';

/**
 * Native-integrity regression test.
 *
 * Bot-detection services read patched web-platform built-ins and unexpected
 * globals as an automation signal, which is how Nav0 ended up on block pages
 * at Klook and TripAdvisor. This test opens a real Nav0 tab on a local
 * fixture page and checks, from the page's point of view, that:
 *
 *   1. the built-ins the ad blocker used to patch are native again,
 *   2. no ad-blocker globals or `window.google` leak into pages, and
 *   3. the IMA SDK request is answered by the redirect stub.
 *
 * Built-ins still overridden by the web-content preload (dialogs,
 * Notification, geolocation, Web Share) are reported as KNOWN_PENDING until
 * that decision is made; they do not fail the run. Empty KNOWN_PENDING to
 * make them fail.
 *
 * Usage: node tests/compatibility/native-integrity-test.js
 */

const { launchNav0, createTab, log, sleep } = require('./lib/nav0');
const { startFixtureServer } = require('./lib/fixtures');

const MUST_BE_NATIVE = [
  'document.createElement',
  'HTMLMediaElement.prototype.play',
  'HTMLScriptElement.prototype.setAttribute',
  'Element.prototype.setAttribute',
  'EventTarget.prototype.addEventListener',
  'Function.prototype.toString',
  'MutationObserver',
];

// Overridden by src/preload/web-content-preload.ts. Tracked, not enforced.
const KNOWN_PENDING = [
  'window.alert',
  'window.confirm',
  'window.prompt',
  'window.Notification',
  'navigator.geolocation.getCurrentPosition',
  'navigator.geolocation.watchPosition',
  'navigator.share',
  'navigator.canShare',
];

function probe(mustBeNative, knownPending) {
  const resolve = (expr) => {
    try {
      // eslint-disable-next-line no-new-func
      return new Function(`return (${expr});`)();
    } catch {
      return undefined;
    }
  };
  const inspect = (expr) => {
    const fn = resolve(expr);
    if (typeof fn !== 'function') return { present: fn !== undefined, native: false };
    return {
      present: true,
      native: /\[native code\]/.test(Function.prototype.toString.call(fn)),
    };
  };
  return {
    url: location.href,
    mustBeNative: mustBeNative.map((e) => [e, inspect(e)]),
    knownPending: knownPending.map((e) => [e, inspect(e)]),
    nav0Globals: Object.getOwnPropertyNames(window).filter((k) => /nav0/i.test(k)),
    hasGoogleGlobal: typeof window.google !== 'undefined',
    webdriver: navigator.webdriver,
  };
}

async function main() {
  const fixtures = await startFixtureServer();
  const nav0 = await launchNav0();
  let failures = 0;
  try {
    const page = await createTab(nav0, fixtures.url('/blank.html'));
    await page.waitForFunction(() => document.readyState === 'complete', { timeout: 20000 });
    await sleep(1000);

    const result = await page.evaluate(probe, MUST_BE_NATIVE, KNOWN_PENDING);
    console.log(`\nProbing ${result.url}`);

    console.log('\nBuilt-ins the ad blocker must not touch:');
    for (const [expr, info] of result.mustBeNative) {
      const ok = info.present && info.native;
      if (!ok) failures++;
      console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${expr}${info.present ? '' : ' (missing)'}`);
    }

    console.log('\nPreload overrides (known, pending a product decision):');
    for (const [expr, info] of result.knownPending) {
      const state = !info.present ? 'absent' : info.native ? 'native' : 'patched';
      console.log(`  ${state === 'native' ? 'PASS' : 'KNOWN_PENDING'}  ${expr} (${state})`);
    }

    const adBlockGlobals = result.nav0Globals.filter((k) => /adblock/i.test(k));
    const preloadGlobals = result.nav0Globals.filter((k) => !/adblock/i.test(k));
    console.log('\nGlobals visible to pages:');
    console.log(
      `  ${adBlockGlobals.length === 0 ? 'PASS' : 'FAIL'}  ad-blocker globals: ${
        adBlockGlobals.join(', ') || 'none'
      }`
    );
    if (adBlockGlobals.length) failures++;
    console.log(
      `  ${preloadGlobals.length === 0 ? 'PASS' : 'KNOWN_PENDING'}  preload globals: ${
        preloadGlobals.join(', ') || 'none'
      }`
    );
    console.log(
      `  ${result.hasGoogleGlobal ? 'FAIL' : 'PASS'}  window.google ${
        result.hasGoogleGlobal ? 'is defined on a page that never loaded IMA' : 'absent'
      }`
    );
    if (result.hasGoogleGlobal) failures++;
    console.log(
      `  ${result.webdriver ? 'FAIL' : 'PASS'}  navigator.webdriver = ${String(result.webdriver)}`
    );
    if (result.webdriver) failures++;

    // IMA stub via redirect. No internet needed: the redirect happens in
    // onBeforeRequest, before the request leaves the browser.
    await page.goto(fixtures.url('/ima.html'), { waitUntil: 'load', timeout: 30000 });
    await sleep(500);
    const ima = await page.evaluate(() => ({
      load: window.__imaLoad,
      hasAdsLoader: !!(window.google && window.google.ima && window.google.ima.AdsLoader),
    }));
    const imaOk = ima.load === 1 && ima.hasAdsLoader;
    if (!imaOk) failures++;
    console.log('\nIMA SDK redirect:');
    console.log(
      `  ${imaOk ? 'PASS' : 'FAIL'}  ima3.js answered by stub (onload=${ima.load}, google.ima.AdsLoader=${ima.hasAdsLoader})`
    );
  } finally {
    nav0.kill();
    await fixtures.close();
    await sleep(1500);
  }

  console.log(failures === 0 ? '\nIntegrity: PASS' : `\nIntegrity: FAIL (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  log(`Fatal: ${err && err.stack ? err.stack : err}`);
  process.exit(2);
});

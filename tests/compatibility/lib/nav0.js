'use strict';

/**
 * Shared launcher for the compatibility tests: starts Nav0 in dev mode with
 * Chromium's remote-debugging endpoint and Nav0's test control server, and
 * hands back a connected Puppeteer browser plus helpers to open real Nav0
 * tabs. A real tab matters: it carries the session SettingsEnforcer
 * configures (ad blocker, cookie policy, user agent) and the web-content
 * preload, so what the harness observes is what a user would get.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const DEFAULT_CDP_PORT = 9229;
const DEFAULT_CONTROL_PORT = 9230;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`  [${ts}] ${msg}`);
}

function httpJson(method, url) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, timeout: 15000 }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body || '{}'));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function waitForPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(port)) return;
    await sleep(1000);
  }
  throw new Error(`Port ${port} did not open within ${timeoutMs}ms`);
}

function hasBinary(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  return dirs.some((dir) => {
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** userData directory Nav0 uses when not packaged (see src/main/index.ts). */
function devUserDataDir() {
  const home = os.homedir();
  let appData;
  if (process.platform === 'darwin') {
    appData = path.join(home, 'Library', 'Application Support');
  } else if (process.platform === 'win32') {
    appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  } else {
    appData = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  }
  return path.join(appData, 'Nav0 (Dev)');
}

/**
 * Merge `overrides` into the dev profile's browser settings before launch.
 * Returns a restore function that puts the previous file back.
 */
function seedBrowserSettings(overrides) {
  const dir = devUserDataDir();
  const file = path.join(dir, 'browser-settings.json');
  fs.mkdirSync(dir, { recursive: true });
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  let current = {};
  if (previous) {
    try {
      current = JSON.parse(previous);
    } catch {
      current = {};
    }
  }
  const merged = { ...current, default: { ...(current.default || {}), ...overrides } };
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return () => {
    try {
      if (previous === null) fs.unlinkSync(file);
      else fs.writeFileSync(file, previous);
    } catch {
      /* best effort */
    }
  };
}

/**
 * Launch Nav0 (electron-forge start) and connect Puppeteer over CDP.
 * On a headless Linux box the app is wrapped in xvfb-run automatically.
 */
async function launchNav0(options = {}) {
  const cdpPort = options.cdpPort || DEFAULT_CDP_PORT;
  const controlPort = options.controlPort || DEFAULT_CONTROL_PORT;
  const startupTimeoutMs = options.startupTimeoutMs || 300000;

  if (await isPortOpen(cdpPort)) throw new Error(`Port ${cdpPort} is already in use`);
  if (await isPortOpen(controlPort)) throw new Error(`Port ${controlPort} is already in use`);

  let command = 'npx';
  const args = [
    'electron-forge',
    'start',
    '--',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    `--remote-debugging-port=${cdpPort}`,
  ];
  if (process.platform === 'linux' && !process.env.DISPLAY && hasBinary('xvfb-run')) {
    args.unshift('-a', '-s', '-screen 0 1366x900x24', command);
    command = 'xvfb-run';
  }

  log(`Launching Nav0 (${command} ${args.join(' ')})`);
  const proc = spawn(command, args, {
    cwd: PROJECT_ROOT,
    detached: true,
    env: {
      ...process.env,
      REMOTE_DEBUGGING_PORT: String(controlPort),
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let exited = false;
  proc.on('exit', (code, signal) => {
    exited = true;
    log(`Nav0 process exited (code=${code}, signal=${signal})`);
  });
  const surface = (chunk) => {
    const line = chunk.toString().trim();
    if (/error|exception|failed/i.test(line) && !/DevTools listening/.test(line)) {
      log(`[nav0] ${line.slice(0, 200)}`);
    }
  };
  proc.stdout.on('data', surface);
  proc.stderr.on('data', surface);

  const kill = () => {
    if (exited) return;
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      try {
        proc.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
  };

  try {
    log(`Waiting for webpack build and CDP port ${cdpPort}...`);
    await waitForPort(cdpPort, startupTimeoutMs);
    await waitForPort(controlPort, 60000);
    const deadline = Date.now() + 60000;
    for (;;) {
      try {
        const status = await httpJson('GET', `http://127.0.0.1:${controlPort}/status`);
        if (status.ready && status.hasWindow) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error('Nav0 window did not become ready');
      await sleep(1000);
    }
    const version = await httpJson('GET', `http://127.0.0.1:${cdpPort}/json/version`);
    const browser = await puppeteer.connect({
      browserWSEndpoint: version.webSocketDebuggerUrl,
      defaultViewport: null,
    });
    log('Connected to Nav0 over CDP');
    return { proc, browser, cdpPort, controlPort, kill };
  } catch (err) {
    kill();
    throw err;
  }
}

/**
 * Open a new Nav0 tab via the control server and return the Puppeteer Page
 * for it. Tab creation is serialised so the new target is unambiguous.
 */
let createTabChain = Promise.resolve();
function createTab(nav0, url = 'about:blank') {
  const run = async () => {
    const existing = new Set(nav0.browser.targets());
    const res = await httpJson(
      'POST',
      `http://127.0.0.1:${nav0.controlPort}/create-tab?url=${encodeURIComponent(url)}`
    );
    if (!res.ok) throw new Error(`create-tab failed: ${JSON.stringify(res)}`);
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const fresh = nav0.browser.targets().filter((t) => !existing.has(t) && t.type() === 'page');
      if (fresh.length > 0) {
        const page = await fresh[fresh.length - 1].page();
        if (page) return page;
      }
      await sleep(250);
    }
    throw new Error('New tab target did not appear');
  };
  createTabChain = createTabChain.then(run, run);
  return createTabChain;
}

async function getCosmeticSelectors(nav0) {
  const res = await httpJson('GET', `http://127.0.0.1:${nav0.controlPort}/adblock-selectors`);
  return Array.isArray(res.selectors) ? res.selectors : [];
}

// Mirrors MULTI_PART_TLDS in src/constants/app-constants.ts.
const MULTI_PART_TLDS = new Set([
  'co.uk',
  'co.jp',
  'co.kr',
  'co.nz',
  'co.za',
  'co.in',
  'co.id',
  'com.au',
  'com.br',
  'com.cn',
  'com.mx',
  'com.tw',
  'com.sg',
  'com.hk',
  'org.uk',
  'org.au',
  'net.au',
  'net.br',
  'ac.uk',
  'gov.uk',
  'gov.au',
  'ne.jp',
  'or.jp',
  'ac.jp',
]);

function registrableDomain(hostname) {
  const parts = String(hostname || '')
    .toLowerCase()
    .split('.');
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length > 2) return parts.slice(-3).join('.');
  return lastTwo;
}

module.exports = {
  PROJECT_ROOT,
  sleep,
  log,
  launchNav0,
  createTab,
  getCosmeticSelectors,
  seedBrowserSettings,
  devUserDataDir,
  registrableDomain,
};

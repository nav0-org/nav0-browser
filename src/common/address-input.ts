import { InAppUrls } from '../constants/app-constants';

// How the address bar reads what was typed into it. The main process
// (Tab.loadURL) uses these to decide where Enter goes; the renderer's
// suggestion lists use isNavigableAddressInput to leave out the "search" row
// for input Enter would open as a URL. Keep both in step: a new kind of input
// that Tab.loadURL navigates to belongs in isNavigableAddressInput as well.

// Anything without whitespace that contains a dot, such as `github.com`.
// There is no TLD list, so `node.js` and `3.14` match too.
export const DOMAIN_PATTERN = /^[^\s]+\.[^\s]+$/;

// Protocols handed off to the OS default handler: communication (mailto,
// tel, sms), calendar (webcal), and common app deep-links (slack, zoom,
// teams, discord, vscode, etc.).
export const EXTERNAL_PROTOCOL_RE =
  /^(mailto|tel|callto|sms|facetime|webcal|slack|zoommtg|zoomus|msteams|discord|spotify|vscode|vscode-insiders|obsidian|notion|figma|linear|raycast):/i;

// The built-in pages Tab.loadURL opens by their Nav0:// URL.
const BUILT_IN_PAGE_URLS = [
  InAppUrls.BOOKMARKS,
  InAppUrls.BROWSER_SETTINGS,
  InAppUrls.DOWNLOADS,
  InAppUrls.HISTORY,
  InAppUrls.NEW_TAB,
  InAppUrls.ABOUT,
];

// Names that only ever resolve on the user's own machine or network: mDNS
// (.local), and the suffixes reserved or commonly used for local development
// and intranets.
const LOCAL_NAME_SUFFIXES = ['.localhost', '.local', '.test', '.lan', '.internal', '.home.arpa'];

// Dotted-quad IPv4 only (`192.168.1.10`), each part 0-255 without leading
// zeros. Shorthand forms such as `3.14` or `10.1`, and `010.0.0.1` (which
// Chromium reads as octal, 8.0.0.1), aren't treated as local addresses.
function parseIPv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function isLocalIPv4([a, b, c, d]: number[]): boolean {
  return (
    a === 127 || // loopback 127.0.0.0/8
    (a === 0 && b === 0 && c === 0 && d === 0) ||
    a === 10 || // private 10.0.0.0/8
    (a === 172 && b >= 16 && b <= 31) || // private 172.16.0.0/12
    (a === 192 && b === 168) || // private 192.168.0.0/16
    (a === 169 && b === 254) // link-local 169.254.0.0/16
  );
}

// The eight 16-bit groups of an IPv6 address (`fe80::1`, `::ffff:10.0.0.1`).
function parseIPv6(host: string): number[] | null {
  const zone = host.indexOf('%');
  const address = zone === -1 ? host : host.slice(0, zone);
  if (!/^[0-9a-f:.]+$/.test(address)) return null;
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (text: string, mayEndInIPv4: boolean): number[] | null => {
    if (text === '') return [];
    const groups: number[] = [];
    const pieces = text.split(':');
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (mayEndInIPv4 && i === pieces.length - 1 && piece.includes('.')) {
        const v4 = parseIPv4(piece);
        if (!v4) return null;
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else if (/^[0-9a-f]{1,4}$/.test(piece)) {
        groups.push(parseInt(piece, 16));
      } else {
        return null;
      }
    }
    return groups;
  };
  if (halves.length === 1) {
    const groups = parseGroups(halves[0], true);
    return groups && groups.length === 8 ? groups : null;
  }
  const head = parseGroups(halves[0], false);
  const tail = parseGroups(halves[1], true);
  if (!head || !tail || head.length + tail.length > 7) return null;
  return [...head, ...new Array(8 - head.length - tail.length).fill(0), ...tail];
}

function isLocalIPv6(groups: number[]): boolean {
  const leadingZeros = groups.slice(0, 5).every((g) => g === 0);
  if (leadingZeros && groups[5] === 0 && groups[6] === 0 && groups[7] === 1) return true; // ::1
  if (leadingZeros && groups[5] === 0xffff) {
    // IPv4-mapped (::ffff:192.168.1.10) is the IPv4 address itself.
    return isLocalIPv4([groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff]);
  }
  return (
    (groups[0] & 0xfe00) === 0xfc00 || // unique-local fc00::/7
    (groups[0] & 0xffc0) === 0xfe80 // link-local fe80::/10
  );
}

/**
 * True for a host on the user's own machine or local network: localhost and
 * *.localhost, 127.0.0.0/8, 0.0.0.0, ::1, the private IPv4 ranges (10/8,
 * 172.16/12, 192.168/16), link-local 169.254/16, IPv6 unique-local fc00::/7
 * and link-local fe80::/10, and names ending in .local (and .test, .lan,
 * .internal, .home.arpa). Such hosts rarely have a valid certificate (routers,
 * printers, NAS boxes, dev servers), so they load over http:// when typed
 * without a scheme, and an explicit http:// isn't upgraded to https://.
 *
 * Takes a host as a URL's `hostname` gives it (`[::1]`, `printer.local.`) or
 * as typed (`::1`, `PRINTER.LOCAL`): brackets, case and one trailing dot don't
 * matter.
 */
export function isLocalHost(host: string): boolean {
  let name = host.trim().toLowerCase();
  if (name.endsWith('.')) name = name.slice(0, -1);
  if (name.startsWith('[') && name.endsWith(']')) name = name.slice(1, -1);
  if (!name) return false;
  if (name.includes(':')) {
    const groups = parseIPv6(name);
    return groups !== null && isLocalIPv6(groups);
  }
  const v4 = parseIPv4(name);
  if (v4) return isLocalIPv4(v4);
  if (name === 'localhost') return true;
  return LOCAL_NAME_SUFFIXES.some((suffix) => name.endsWith(suffix) && name.length > suffix.length);
}

/** True when a full URL (`http://192.168.1.10/admin`) points at a local host. */
export function isLocalUrl(url: string): boolean {
  try {
    return isLocalHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The host of input typed without a scheme: `192.168.1.10:8080/admin` →
 * `192.168.1.10`, `[::1]:3000` → `[::1]`, `me@printer.local` →
 * `printer.local`. Null when it has no host part a URL could start with:
 * whitespace, an unbracketed IPv6 address (`::1`), or a colon not followed by
 * a port (`about:blank`, `HTTP://…`).
 */
export function hostOfSchemelessInput(input: string): string | null {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;
  // The URL parser ends the authority at /, ?, # and (for http) \ too.
  let authority = raw.split(/[/?#\\]/, 1)[0];
  authority = authority.slice(authority.lastIndexOf('@') + 1);
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close === -1) return null;
    const rest = authority.slice(close + 1);
    if (rest !== '' && !/^:\d{1,5}$/.test(rest)) return null;
    return authority.slice(0, close + 1);
  }
  const colon = authority.indexOf(':');
  if (colon === -1) return authority || null;
  if (!/^:\d{1,5}$/.test(authority.slice(colon))) return null;
  return authority.slice(0, colon) || null;
}

/**
 * Input typed without a scheme that points at a local host, with an optional
 * :port and path (`localhost:3000`, `192.168.1.1`, `printer.local/status`,
 * `[::1]:8080`). It loads over http://.
 */
export function isLocalAddressInput(input: string): boolean {
  const host = hostOfSchemelessInput(input);
  return host !== null && isLocalHost(host);
}

/**
 * True when pressing Enter on this input opens it as an address (a built-in
 * page, an app link, a file, a web URL, a local host or a bare domain), false
 * when it searches the default engine with it.
 */
export function isNavigableAddressInput(input: string): boolean {
  const value = input.trim();
  if (!value) return false;
  return (
    BUILT_IN_PAGE_URLS.some((pageUrl) => value.startsWith(pageUrl)) ||
    EXTERNAL_PROTOCOL_RE.test(value) ||
    value.startsWith('file://') ||
    value.startsWith('http://') ||
    value.startsWith('https://') ||
    isLocalAddressInput(value) ||
    DOMAIN_PATTERN.test(value)
  );
}

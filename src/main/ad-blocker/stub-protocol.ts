import { protocol, Session } from 'electron';
import { IMA_SDK_STUB_SCRIPT } from './ima-stub';

/**
 * Custom scheme that serves the ad blocker's stub resources.
 *
 * The ad blocker answers some blocked requests with a harmless stand-in
 * instead of cancelling them (today: the Google IMA SDK, see ima-stub.ts).
 * It does that with a webRequest redirect. Chromium's network service
 * refuses redirects to data: URLs, but Electron routes a redirect to a
 * registered custom scheme through that scheme's handler, so the stubs are
 * served from nav0-stub:// by the handler below.
 *
 * The scheme is marked standard and secure so it can be a redirect target
 * from an https page without a mixed-content block, CORS-enabled so
 * crossorigin script tags accept it, and CSP-bypassing because the page's
 * script-src cannot be expected to list it: it is replacing a script the
 * page explicitly asked for.
 */
export const STUB_SCHEME = 'nav0-stub';
export const IMA_STUB_URL = `${STUB_SCHEME}://ad-blocker/ima3.js`;

const RESOURCES: Record<string, { body: string; type: string }> = {
  '/ima3.js': { body: IMA_SDK_STUB_SCRIPT, type: 'application/javascript' },
};

/** Must run before app ready; registering later throws. */
export function registerStubSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: STUB_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        bypassCSP: true,
      },
    },
  ]);
}

/** Install the handler on a session. Safe to call more than once. */
export function installStubProtocol(ses: Session): void {
  if (ses.protocol.isProtocolHandled(STUB_SCHEME)) return;
  ses.protocol.handle(STUB_SCHEME, (request) => {
    let pathname = '';
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      /* fall through to 404 */
    }
    const resource = RESOURCES[pathname];
    if (!resource) return new Response('', { status: 404 });
    return new Response(resource.body, {
      headers: {
        'Content-Type': resource.type,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });
  });
}

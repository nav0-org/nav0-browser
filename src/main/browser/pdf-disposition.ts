type ResponseHeaders = Record<string, string[]>;

function headerValue(headers: ResponseHeaders, name: string): string | null {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) return (headers[key]?.[0] || '').toLowerCase();
  }
  return null;
}

/**
 * Keeps a PDF showing in its tab: drops a PDF response's Content-Disposition
 * unless it's `attachment`. Chromium already shows `inline`, no disposition
 * and a bare `filename=` in the tab, but saves a PDF whose disposition type
 * it doesn't know (`x-weird; filename=…`) as a download.
 *
 * An explicit `attachment` stays: the server means a download (e.g. Gmail's
 * "Download attachment"), and forcing it inline makes Chromium's PDF viewer
 * load in a cross-origin context that crashes the sandboxed renderer.
 *
 * Returns the headers unchanged (the same object) when there's nothing to do.
 * Part of the session's single onHeadersReceived listener
 * (SettingsEnforcer.applyResponseHeaderPolicy).
 */
export function keepPdfInline(headers: ResponseHeaders): ResponseHeaders {
  if (!(headerValue(headers, 'content-type') || '').includes('application/pdf')) return headers;
  const disposition = headerValue(headers, 'content-disposition');
  if (disposition === null || disposition.trim().startsWith('attachment')) return headers;

  const newHeaders = { ...headers };
  for (const key of Object.keys(newHeaders)) {
    if (key.toLowerCase() === 'content-disposition') delete newHeaders[key];
  }
  return newHeaders;
}

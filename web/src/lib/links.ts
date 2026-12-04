/**
 * Student and results links carry a secret key after `#k=`. The browser never sends the fragment to the server in the
 * URL (so it does not end up in proxy or CDN logs); the app sends it in the X-Link-Key header instead. Together with
 * the access/results code it unlocks the keys that encrypt the survey on the server.
 */
const KEY_RE = /(?:^#|&)k=([A-Za-z0-9_-]{43})(?:&|$)/;

export function linkKeyFromHash(hash: string = typeof window !== 'undefined' ? window.location.hash : ''): string | null {
  return KEY_RE.exec(hash)?.[1] ?? null;
}

export function linkKeyHeaders(key: string | null | undefined): Record<string, string> {
  return key ? { 'X-Link-Key': key } : {};
}

export function studentLink(origin: string, slug: string, key: string | null | undefined): string {
  return `${origin}/s/${slug}${key ? `#k=${key}` : ''}`;
}

export function resultsLink(origin: string, slug: string, key: string | null | undefined): string {
  return `${origin}/r/${slug}${key ? `#k=${key}` : ''}`;
}

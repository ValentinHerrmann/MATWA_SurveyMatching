import { describe, expect, it } from 'vitest';
import { adminCredsFromHash, adminLink } from '../src/lib/links';

describe('admin links', () => {
  it('builds a link with and without the PIN', () => {
    expect(adminLink('https://x.test', 'abc', 'TOK_en-1')).toBe('https://x.test/a/abc#t=TOK_en-1');
    expect(adminLink('https://x.test', 'abc', 'TOK_en-1', '123456')).toBe('https://x.test/a/abc#t=TOK_en-1&p=123456');
  });

  it('reads token and PIN from the fragment', () => {
    expect(adminCredsFromHash('#t=TOK')).toEqual({ token: 'TOK', pin: null });
    expect(adminCredsFromHash('#t=TOK&p=123456')).toEqual({ token: 'TOK', pin: '123456' });
    expect(adminCredsFromHash('#p=12%2034&t=TOK')).toEqual({ token: 'TOK', pin: '12 34' });
    expect(adminCredsFromHash('')).toEqual({ token: null, pin: null });
  });

  it('round-trips', () => {
    const url = new URL(adminLink('https://x.test', 's', 'T', '9 8&7'));
    expect(adminCredsFromHash(url.hash)).toEqual({ token: 'T', pin: '9 8&7' });
  });
});

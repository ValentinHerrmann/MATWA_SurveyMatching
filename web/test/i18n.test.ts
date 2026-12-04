import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@matwa/shared';
import { de } from '../src/lib/i18n/de';
import { en } from '../src/lib/i18n/en';

const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('i18n dictionaries', () => {
  it('have identical keys', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
  });
  it('use the same placeholders in both languages', () => {
    for (const k of Object.keys(de) as (keyof typeof de)[]) {
      expect(params(en[k]), k).toEqual(params(de[k]));
    }
  });
  it('translate every API error code', () => {
    for (const code of [...ERROR_CODES, 'NETWORK']) {
      expect(de, code).toHaveProperty([`error.${code}`]);
    }
  });
  it('have no empty messages', () => {
    for (const [k, v] of [...Object.entries(de), ...Object.entries(en)]) expect(v.trim().length, k).toBeGreaterThan(0);
  });
});

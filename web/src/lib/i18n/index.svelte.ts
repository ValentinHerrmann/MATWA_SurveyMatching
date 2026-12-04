import { de } from './de';
import { en } from './en';

export type Locale = 'de' | 'en';
export type MessageKey = keyof typeof de;

const dictionaries: Record<Locale, Record<MessageKey, string>> = { de, en };

function detect(): Locale {
  try {
    const stored = localStorage.getItem('locale');
    if (stored === 'de' || stored === 'en') return stored;
  } catch {
    /* ignore */
  }
  const nav = typeof navigator !== 'undefined' ? navigator.language : 'de';
  return nav.toLowerCase().startsWith('de') ? 'de' : 'en';
}

export const i18n = $state<{ locale: Locale }>({ locale: 'de' });

export function initLocale(): void {
  i18n.locale = detect();
  document.documentElement.lang = i18n.locale;
}

export function setLocale(l: Locale): void {
  i18n.locale = l;
  document.documentElement.lang = l;
  try {
    localStorage.setItem('locale', l);
  } catch {
    /* ignore */
  }
}

/** Translate a key; `{name}` placeholders are replaced from params. */
export function t(key: MessageKey, params: Record<string, string | number> = {}): string {
  const msg = dictionaries[i18n.locale][key] ?? dictionaries.de[key] ?? key;
  return msg.replace(/\{(\w+)\}/g, (_, k: string) => (k in params ? String(params[k]) : `{${k}}`));
}

/** Translate an API error code, falling back to the generic message. */
export function tError(code: string | undefined): string {
  const key = `error.${code}` as MessageKey;
  return key in dictionaries.de ? t(key) : t('error.INTERNAL');
}

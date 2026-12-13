import { UI_LOCALES, type UiLocale } from '../types.ts';
import {
  WUF_DICTIONARIES,
  WUF_TRANSLATION_KEYS,
  type WufI18nKey,
} from './locales.ts';

export { WUF_DICTIONARIES, WUF_TRANSLATION_KEYS, type WufI18nKey };

export function resolveUiLocale(raw?: string | null): UiLocale {
  const [language, scriptOrRegion] = (raw ?? '').trim().toLowerCase().split(/[-_]/, 2);
  if (language === 'zh') {
    return ['tw', 'hk', 'hant'].includes(scriptOrRegion) ? 'zh-TW' : 'zh-CN';
  }
  return UI_LOCALES.find(locale => locale === language) ?? 'zh-TW';
}

export function t(locale: UiLocale, key: WufI18nKey): string {
  const dict = WUF_DICTIONARIES[locale] ?? WUF_DICTIONARIES['zh-TW'];
  return dict[key] ?? WUF_DICTIONARIES['zh-TW'][key] ?? key;
}

export function applyI18nToDom(root: ParentNode, locale: UiLocale): void {
  const elements = root.querySelectorAll<HTMLElement>('[data-wuf-i18n]');
  for (const el of elements) {
    const key = el.getAttribute('data-wuf-i18n') as WufI18nKey | null;
    if (key && key in WUF_DICTIONARIES['zh-TW']) {
      el.textContent = t(locale, key);
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-wuf-i18n-title]')) {
    const key = el.getAttribute('data-wuf-i18n-title') as WufI18nKey | null;
    if (key && key in WUF_DICTIONARIES['zh-TW']) {
      const label = t(locale, key);
      el.title = label;
      el.setAttribute('aria-label', label);
    }
  }
}

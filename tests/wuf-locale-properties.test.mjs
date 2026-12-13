import test from 'node:test';
import assert from 'node:assert/strict';
import { UI_LOCALES, WUF_DICTIONARIES, WUF_TRANSLATION_KEYS, resolveUiLocale, t } from '../dist/wuf/index.js';

test('all UI dictionaries match the canonical key sequence and fallback text', () => {
  assert.deepEqual(Object.keys(WUF_DICTIONARIES).sort(), [...UI_LOCALES].sort());
  assert.equal(new Set(WUF_TRANSLATION_KEYS).size, WUF_TRANSLATION_KEYS.length);
  for (const locale of UI_LOCALES) {
    assert.deepEqual(Object.keys(WUF_DICTIONARIES[locale]), WUF_TRANSLATION_KEYS);
    for (const key of WUF_TRANSLATION_KEYS) {
      assert.equal(t(locale, key), WUF_DICTIONARIES[locale][key]);
      assert.equal(t('unknown', key), WUF_DICTIONARIES['zh-TW'][key]);
    }
  }
});

test('locale matching respects complete language subtags, region separators and case', () => {
  for (const lang of ['en', 'ja', 'ko', 'es', 'fr', 'de']) {
    for (const suffix of ['', '-US', '_us']) {
      assert.equal(resolveUiLocale(' ' + lang.toUpperCase() + suffix + ' '), lang);
    }
    assert.equal(resolveUiLocale(lang + 'x'), 'zh-TW');
  }
  for (const tag of ['kok', 'frs', 'deu', 'zh-Hant-HK', 'zh_tw', 'zh-HK']) {
    assert.equal(resolveUiLocale(tag), 'zh-TW', tag);
  }
  for (const tag of ['zh', 'zh_CN', 'zh-Hans-CN']) assert.equal(resolveUiLocale(tag), 'zh-CN');
});

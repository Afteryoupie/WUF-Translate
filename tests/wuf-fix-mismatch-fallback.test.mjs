import test from 'node:test';
import assert from 'node:assert/strict';

import {
  executeTranslation,
  DEFAULT_SETTINGS,
  DEFAULT_LOCAL_SECRETS,
} from '../dist/wuf/index.js';

test('executeTranslation: automatically recovers from Segment count mismatch via bisection fallback', async () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.webpage.engine = 'openai-compat-local';
  const secrets = structuredClone(DEFAULT_LOCAL_SECRETS);

  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (/\/api\/(status|wake)/.test(String(url))) return Response.json({ status: 'running' });
    calls++;
    const input = JSON.parse(init.body).messages[1].content;
    const content = input.includes('---WUF-SEG---') ? '合併翻譯輸出' : `[譯:${input.trim()}]`;
    return Response.json({ choices: [{ message: { content } }] });
  };
  try {
    for (let size = 1; size <= 9; size++) {
      calls = 0;
      const texts = Array.from({ length: size }, (_, i) => '段落' + i);
      const result = await executeTranslation({ texts, targetLanguage: 'zh-TW',
        engine: 'openai-compat-local', purpose: 'webpage' }, settings, secrets);
      assert.deepEqual(result.translations, texts.map(text => `[譯:${text}]`));
      assert.equal(calls, 2 * size - 1);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('HTTP failures do not fan out into recursive retries', async () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.providers.online.baseUrl = 'https://translation.example/v1';
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    for (const status of [400, 401, 403, 429, 500, 503]) for (const size of [1, 3, 4, 8]) {
      calls = 0;
      globalThis.fetch = async () => { calls++; return new Response('Unavailable', { status }); };
      const texts = Array.from({ length: size }, (_, i) => 'item ' + i);
      await assert.rejects(executeTranslation({ texts, targetLanguage: 'zh-TW',
        engine: 'openai-compat-online', purpose: 'webpage' }, settings, structuredClone(DEFAULT_LOCAL_SECRETS)));
      assert.equal(calls, 1);
    }
  } finally { globalThis.fetch = originalFetch; }
});

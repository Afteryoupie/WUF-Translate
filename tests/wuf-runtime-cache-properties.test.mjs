import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, DEFAULT_LOCAL_SECRETS, handleRuntimeMessage, globalCacheManager } from '../dist/wuf/index.js';

test('runtime cache hits require the same purpose, effective provider, credential and generation parameters', async t => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const secrets = structuredClone(DEFAULT_LOCAL_SECRETS);
  const provider = settings.providers.online;
  provider.baseUrl = 'https://fixture.example/v1';
  settings.openccEnabled = false;
  const chrome = globalThis.chrome;
  globalThis.chrome = { storage: {
    sync: { get: async () => ({ wufSettings: settings }) },
    local: { get: async () => ({ wufSecrets: secrets }) },
  } };
  t.after(async () => { globalThis.chrome = chrome; await globalCacheManager.clear(); });
  const writes = t.mock.method(globalCacheManager, 'setBatch');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '這是第' + ++calls + '次翻譯。' } }],
  }));
  const run = purpose => handleRuntimeMessage({ type: 'wuf:translate-text', request: {
    texts: ['Hello there.'], engine: 'openai-compat-online', purpose,
    sourceLanguage: 'en', targetLanguage: 'zh-TW',
  } });
  for (const purpose of ['subtitle', 'webpage', 'manual']) {
    for (const model of ['model-A', 'model-B']) for (const key of ['fixture-alpha', 'fixture-beta']) {
      for (const temperature of [0.1, 0.7]) {
        Object.assign(provider, { model, temperature });
        secrets.providerApiKeys.online = key;
        const expected = calls + 1;
        for (let i = 0; i < 2; i++) {
          const result = await run(purpose);
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(calls, expected, [purpose, model, temperature, i].join(' '));
          assert.deepEqual(result.data.translations, ['這是第' + expected + '次翻譯。']);
          await writes.mock.calls.at(-1)?.result;
          assert.ok(!JSON.stringify(writes.mock.calls.at(-1)?.arguments).includes(key));
        }
      }
    }
  }
});

test('credential-bearing runtime requests bypass literal cache storage without Web Crypto', async t => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.providers.online.baseUrl = 'https://fixture.example/v1';
  settings.providers.online.model = 'test-model';
  settings.openccEnabled = false;
  const chrome = globalThis.chrome;
  const crypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  t.after(() => {
    globalThis.chrome = chrome;
    Object.defineProperty(globalThis, 'crypto', crypto);
  });
  globalThis.chrome = { storage: {
    sync: { get: async () => ({ wufSettings: settings }) },
    local: { get: async () => ({ wufSecrets: { providerApiKeys: { online: 'fixture-secret' } } }) },
  } };
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  const reads = t.mock.method(globalCacheManager, 'get', async () => null);
  const writes = t.mock.method(globalCacheManager, 'setBatch', async () => {});
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '這是一句譯文。' } }],
  }));
  for (const purpose of ['subtitle', 'webpage', 'manual']) {
    const result = await handleRuntimeMessage({ type: 'wuf:translate-text', request: {
      texts: ['Hello there.'], engine: 'openai-compat-online', purpose,
      sourceLanguage: 'en', targetLanguage: 'zh-TW',
    } });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(reads.mock.callCount() + writes.mock.callCount(), 0);
  }
});

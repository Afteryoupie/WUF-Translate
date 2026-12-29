import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractRawModelIds, resolveSavedModelId, buildChatCompletionRequestBody,
  DEFAULT_LOCAL_PROFILE, validateProtectedWebpageText, createSubtitleWorker,
} from '../dist/wuf/index.js';

test('non-Watchdog catalogs preserve raw IDs and first occurrence order', () => {
  const ids = ['default', 'permissive', '/models/x.gguf', 'C:\\models\\x.bin', 'org/model'];
  for (const a of ids) for (const b of ids) {
    const data = [null, { id: ' ' + a }, { id: b }, { id: a + ' ' }];
    assert.deepEqual(extractRawModelIds({ data }), [...new Set([a, b])]);
    assert.equal(resolveSavedModelId(a, [{ id: b, aliases: [a] }]).resolved, a);
  }
});

test('Riva prefix is idempotent across model IDs, target languages and input lengths', () => {
  for (const model of ['RIVA', 'nvidia/riva-test']) for (const targetLanguage of ['zh-TW', 'ja', 'de']) {
    const provider = { ...DEFAULT_LOCAL_PROFILE, model, effectiveModel: model };
    const build = texts => buildChatCompletionRequestBody({ provider, texts, targetLanguage }).body;
    for (const texts of [['one'], ['one', 'two']]) {
      const body = build(texts);
      const content = body.messages[1].content;
      assert.match(content, /^Translate this into /);
      assert.equal(build([content]).messages[1].content, content);
      assert.equal('target_language' in body, false);
    }
  }
});

test('protected hyperlink pairs retain text and reject dropped or inverted markers', () => {
  for (let i = 0; i < 32; i++) {
    const open = '⟪WUF_LINK' + i + '⟫', close = '⟪WUF_LINK' + (32 + i) + '⟫';
    const source = 'Visit ' + open + 'docs' + close + '.';
    for (const label of ['說明', 'ドキュメント', 'docs']) {
      const translated = '閱讀 ' + open + label + close + '。';
      assert.equal(validateProtectedWebpageText(source, translated), translated);
      for (const corrupted of [translated.replace(open, ''), translated.replace(label, ''), '閱讀 ' + close + label + open])
        assert.equal(validateProtectedWebpageText(source, corrupted), undefined);
    }
  }
});

test('rejected sentences never block pending neighbors across all four-sentence outcome sequences', async () => {
  const sentences = Array.from({ length: 4 }, (_, i) => ({
    id: String(i), text: 'Dialogue', startMs: i * 1000, endMs: (i + 1) * 1000, sourceSegs: [],
  }));
  for (let mask = 0; mask < 16; mask++) {
    const calls = [];
    const worker = createSubtitleWorker({
      getPlayback: () => ({ nowMs: 0, playbackRate: 1 }), now: () => 0,
      setTimer: () => assert.fail('unexpected retry'), clearTimer() {}, capacity: () => 1,
      translate: async s => {
        calls.push(s.id);
        return mask & (1 << Number(s.id))
          ? { ok: false, error: { code: 'CONTENT_REJECTED', status: 500 } }
          : { ok: true, translation: '譯文' };
      },
      onResult() {}, onError() {}, onDiagnostic() {},
    });
    try {
      worker.replaceSession({ generation: 1, engine: 'openai-compat-local', sentences });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(calls, sentences.map(s => s.id));
      for (const s of sentences) assert.equal(worker.getSentenceStatus(s.id), mask & (1 << Number(s.id)) ? 'failed' : 'done');
    } finally { worker.dispose(); }
  }
});

test('batches preserve input order, make progress on oversized items, and respect both budgets', async () => {
  const { partitionTextBatches, partitionWebpageBatches } = await import('../dist/wuf/index.js');
  for (let pattern = 0; pattern < 64; pattern++) {
    const items = Array.from({ length: 6 }, (_, i) => ({ index: i, text: 'x'.repeat((pattern >> i) & 1 ? 5 : 1) }));
    for (const firstCount of [1, 2, 4]) for (const firstChars of [1, 4, 7]) {
      const batches = partitionTextBatches(items, firstCount, firstChars, 3, 6);
      const units = items.map(({text, index}) => ({sourceText: text, index}));
      const page = partitionWebpageBatches(units, {
        firstBatchUnits: firstCount, firstBatchChars: firstChars, webBatchUnits: 3, webBatchChars: 6,
      });
      assert.deepEqual(page, batches.map((batch, i) => ({
        units: batch.map(item => units[item.index]), isFirstBatch: i === 0,
      })));
      assert.deepEqual(batches.flat(), items);
      let consumed = 0;
      for (const [i, batch] of batches.entries()) {
        const count = i ? 3 : firstCount, chars = i ? 6 : firstChars;
        const size = batch.reduce((sum, item) => sum + item.text.length, 0);
        consumed += batch.length;
        assert.ok(batch.length >= 1 && batch.length <= count);
        assert.ok(size <= chars || batch.length === 1);
        assert.ok(consumed === items.length || batch.length === count || size + items[consumed].text.length > chars);
      }
    }
  }
});

test('moving a colon-delimited segment across the model/text boundary cannot reuse a translation', async () => {
  const { CacheManager } = await import('../dist/wuf/index.js');
  const cache = new CacheManager();
  for (const segment of ['latest', '7b', '路徑', ':']) {
    const base = { engine: 'local', targetLang: 'ja' };
    const a = { ...base, model: 'model:' + segment, text: 'hello' };
    const b = { ...base, model: 'model', text: segment + ':hello' };
    await cache.set({ ...a, translatedText: 'こんにちは' });
    assert.equal(await cache.get(b), null);
    assert.equal(await cache.get(a), 'こんにちは');
  }
});

test('case-sensitive provider identities remain distinct', async () => {
  const { computeCacheKey } = await import('../dist/wuf/index.js');
  for (const model of ['Org/Model', '/models/A.gguf', '["https://example.org/API","Test"]']) {
    const key = { model, text: 'Hello', engine: 'local', targetLang: 'ja' };
    assert.notEqual(await computeCacheKey(key), await computeCacheKey({ ...key, model: model.toLowerCase() }));
  }
});

test('Google page translations respect the requested source language across cache hits', async t => {
  const { handleRuntimeMessage, DEFAULT_SETTINGS, globalCacheManager } = await import('../dist/wuf/index.js');
  const original = globalThis.chrome;
  globalThis.chrome = { storage: { sync: { get: async () => ({ wufSettings: DEFAULT_SETTINGS }) }, local: { get: async () => ({}) } } };
  t.after(async () => { globalThis.chrome = original; await globalCacheManager.clear(); });
  const calls = [];
  const writes = t.mock.method(globalCacheManager, 'setBatch');
  t.mock.method(globalThis, 'fetch', async url => {
    const lang = new URL(url).searchParams.get('sl');
    calls.push(lang);
    return Response.json([[['result-' + lang, 'gift']]]);
  });
  for (const sourceLanguage of ['en', 'de', 'fr', 'de', 'en']) {
    const result = await handleRuntimeMessage({ type: 'wuf:translate-text', request: {
      texts: ['gift'], sourceLanguage, targetLanguage: 'ja', purpose: 'webpage', engine: 'google-translate',
    } });
    assert.deepEqual(result.data?.translations, ['result-' + sourceLanguage], JSON.stringify(result));
    // The background handler writes through to the cache asynchronously.
    await writes.mock.calls.at(-1)?.result;
  }
  assert.deepEqual(calls, ['en', 'de', 'fr']);
});

test('without Web Crypto, equal polynomial hashes cannot cross translation boundaries', async () => {
  const { computeCacheKey } = await import('../dist/wuf/index.js');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    for (const prefix of ['', 'a:', '中文']) {
      const key = text => computeCacheKey({ text: prefix + text, engine: 'local', targetLang: 'ja' });
      assert.notEqual(await key('Aa'), await key('BB'));
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
    else delete globalThis.crypto;
  }
});

test('Google shares three slots across protected fragments and preserves exact positions', async t => {
  const { translateWithGoogle } = await import('../dist/wuf/index.js');
  let active = 0, peak = 0;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const q = new URL(url).searchParams.get('q');
    calls.push(q);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return Response.json([[['[' + q + ']', q]]]);
  });
  for (const count of [3, 1, 8]) for (const distinct of [count, 1, 2]) {
    calls.length = peak = 0;
    const rows = Array.from({ length: count }, (_, i) => ['A'+i%distinct, 'B'+i%distinct, 'C'+i%distinct]);
    const render = ([a,b,c], i) => a + '⟪WUF_LINK'+i+'⟫' + b + '<<<WUF_END_'+i+'>>>' + c;
    const texts = [...rows.map(render), '', '  ', '⟪WUF_LINK0⟫⟪WUF_LINK1⟫'];
    const result = await translateWithGoogle({ texts, targetLanguage: 'ja' });
    assert.equal(peak, 3);
    assert.deepEqual(calls.sort(), [...new Set(rows.flat())].sort());
    assert.deepEqual(result, [...rows.map((row, i) => render(row.map(q => '['+q+']'), i)), ...texts.slice(-3)]);
  }
});

test('Google stops dequeuing after a terminal provider failure', async t => {
  const { translateWithGoogle } = await import('../dist/wuf/index.js');
  for (const status of [403, 429, 503]) {
    let calls = 0;
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      if (++calls === 1) return new Response('failed', { status });
      await new Promise(resolve => setImmediate(resolve));
      return Response.json([[['ok']]]);
    });
    await assert.rejects(translateWithGoogle({
      texts: Array.from({length: 12}, (_, i) => String(i)), targetLanguage: 'ja',
    }), { status });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 3);
    mock.mock.restore();
  }
});

test('every available Response reader observes caller cancellation and releases the listener', async t => {
  const { fetchWithTimeoutAndCancel } = await import('../dist/wuf/index.js');
  const { getEventListeners } = await import('node:events');
  t.mock.method(globalThis, 'fetch', async () => new Response('{"ok":true}', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  }));
  for (const reader of ['json', 'text', 'arrayBuffer', 'blob', 'formData', 'bytes']) {
    if (!Response.prototype[reader]) continue;
    for (const phase of ['before', 'during', 'after']) {
      const controller = new AbortController();
      const { signal } = controller;
      const response = await fetchWithTimeoutAndCancel('https://example.test', {}, {
        signal, timeoutMs: 10000, provider: 'fixture',
      });
      if (phase === 'before') controller.abort();
      const read = response[reader]();
      if (phase === 'during') controller.abort();
      if (phase === 'after') await read;
      else await assert.rejects(read, { code: 'ABORTED' }, reader + ' ' + phase);
      assert.equal(getEventListeners(signal, 'abort').length, 0, reader + ' ' + phase);
    }
  }
});

test('explicit local models require one readiness probe per inference and none on a cache hit', async t => {
  const { translateLocalWebpage, DEFAULT_SETTINGS, DEFAULT_LOCAL_SECRETS, globalCacheManager } = await import('../dist/wuf/index.js');
  const settings = structuredClone(DEFAULT_SETTINGS), secrets = structuredClone(DEFAULT_LOCAL_SECRETS);
  const local = settings.providers.local;
  local.model = 'explicit';
  const req = { engine: 'openai-compat-local', purpose: 'webpage', targetLanguage: 'ja', texts: ['Hello world.'] };
  let probes = 0, calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/chat/completions')) {
      return Response.json({ choices: [{message: {content: '訳' + ++calls}}] });
    }
    probes++;
    return Response.json({ status: 'running', current_model_id: local.model });
  });
  t.after(() => globalCacheManager.clear());
  for (const port of [8080, 18091]) for (const key of ['', 'key-a', 'key-b']) for (const temp of [0.1, 0.8]) {
    local.baseUrl = 'http://127.0.0.1:' + port + '/v1';
    secrets.providerApiKeys.local = key;
    local.temperature = temp;
    const before = calls;
    for (const cached of [0, 1]) {
      const result = await translateLocalWebpage(req, settings, secrets);
      assert.equal(result.cached, cached);
      assert.deepEqual(result.translations, ['訳' + (before + 1)]);
      assert.equal(calls, before + 1);
      assert.equal(probes, calls);
    }
  }
});

test('authenticated local requests skip literal cache keys when digest is unavailable', async t => {
  const { translateLocalWebpage, DEFAULT_SETTINGS, DEFAULT_LOCAL_SECRETS, globalCacheManager } = await import('../dist/wuf/index.js');
  const settings = structuredClone(DEFAULT_SETTINGS), secrets = structuredClone(DEFAULT_LOCAL_SECRETS);
  settings.providers.local.model = 'explicit';
  secrets.providerApiKeys.local = 'fixture';
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  t.after(() => Object.defineProperty(globalThis, 'crypto', descriptor));
  const reads = t.mock.method(globalCacheManager, 'get', async () => null);
  const writes = t.mock.method(globalCacheManager, 'set', async () => {});
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.endsWith('/chat/completions')
    ? { choices: [{ message: { content: '訳文' } }] } : { status: 'running', current_model_id: 'explicit' }));
  for (const crypto of [undefined, { subtle: {} }]) {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: crypto });
    await translateLocalWebpage({ engine: 'openai-compat-local', purpose: 'webpage', targetLanguage: 'ja',
      texts: ['Test paragraph'] }, settings, secrets);
    assert.equal(reads.mock.callCount() + writes.mock.callCount(), 0);
  }
});

test('invalid concurrency never drops scheduled batches', async () => {
  const { scheduleBatchTranslation } = await import('../dist/wuf/index.js');
  const texts = ['a', 'b', 'c'];
  for (const concurrency of [NaN, 0, -1, Infinity]) {
    assert.deepEqual(await scheduleBatchTranslation({
      texts, targetLang: 'ja', engine: 'test', translateFn: async batch => batch.map(t => '訳' + t),
      config: { concurrency, firstBatchMaxCount: 1, cache: { get: async () => null, setBatch: async () => {} } },
    }), texts.map(t => '訳' + t));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { stripSpeakerPrefix, runSubtitleDecisionPipeline, SubtitleDecisionEngine,
  DEFAULT_ONLINE_PROFILE, translateWithOpenAICompat } from '../dist/wuf/index.js';

test('speaker cleanup is idempotent across repeated markers and sound tags', async () => {
  const markers = ['>>', '＞＞', '≫'];
  for (const a of markers) for (const b of markers) {
    const input = a + ' ' + b + ' Hello';
    assert.equal(stripSpeakerPrefix(input), 'Hello');
    assert.equal(stripSpeakerPrefix(stripSpeakerPrefix(input)), 'Hello');
    for (const tag of ['[Music]', '[拍手]', '[laughter]']) {
      const texts = [tag, tag + ' ' + input, a + ' ' + tag + ' ' + b + ' Hello'];
      const seen = [];
      const result = await runSubtitleDecisionPipeline({ texts }, {}, async p => {
        seen.push(...p.texts);
        return { ok: true, result: p.texts.map(() => '你好') };
      });
      assert.deepEqual(seen, ['Hello', 'Hello']);
      assert.deepEqual(result.result, ['', '你好', '你好']);
    }
  }
});

test('same-language detection ignores case and separators but distinguishes Chinese variants', () => {
  const engine = new SubtitleDecisionEngine();
  for (const [locale, text] of [['zh-TW', '繁體中文'], ['ja-JP', 'こんにちは'], ['ko-KR', '안녕하세요'], ['en-US', 'Hello']]) {
    for (const source of [locale, locale.toUpperCase(), locale.replace('-', '_')]) {
      assert.equal(engine.fallbackEvaluate(text, locale, source).needs_translation, false);
    }
  }
  assert.equal(engine.fallbackEvaluate('简体中文', 'ZH-TW', 'zh-CN').needs_translation, true);
});

test('repair and cache indices stay aligned after filtering mixed subtitle batches', async () => {
  for (let mask = 0; mask < 27; mask++) {
    const outcomes = [1, 3, 9].map(divisor => Math.floor(mask / divisor) % 3);
    const sources = ['First line', 'Second line', 'Third line'];
    const bad = sources.filter((_, i) => outcomes[i] !== 0);
    const expected = outcomes.map((o,i) => o === 2 ? null : '譯文' + i);
    let committed, attempts = 0;
    const result = await runSubtitleDecisionPipeline({
      texts: ['[Music]', sources[0], 'A123', sources[1], '[拍手]', sources[2]],
    }, {}, async p => {
      attempts++;
      if (p.skipCache) {
        assert.deepEqual(p.texts, bad);
        return { ok: true, result: bad.map(s => expected[sources.indexOf(s)] ?? '[SEG_1]') };
      }
      assert.deepEqual(p.texts, sources);
      return { ok: true, result: outcomes.map((o,i) => o ? ' ' : expected[i]),
        commitSubtitleCache: async values => { committed = values; } };
    });
    assert.equal(attempts, bad.length ? 2 : 1);
    assert.deepEqual(committed, expected);
    assert.deepEqual(result.result, ['', expected[0], 'A123', expected[1], '', expected[2]]);
    assert.deepEqual(result.decisionRejected, [1, 3, 5].filter((_,i) => outcomes[i] === 2));
  }
});

test('explicit rejection survives whitespace and error envelopes while generic outages remain retryable', async t => {
  const provider = { ...DEFAULT_ONLINE_PROFILE, profileType: 'online', baseUrl: 'https://fixture.example/v1',
    model: 'fixture', effectiveModel: 'fixture', apiKey: '' };
  let payload;
  t.mock.method(globalThis, 'fetch', async () => Response.json(payload, {status: 500}));
  for (const separator of [' ', '  ', '\n']) for (const rejected of [true, false]) {
    const message = rejected ? ['Safety', 'guardrails', 'were', 'triggered.'].join(separator) : 'Server unavailable';
    for (payload of [{ error: {message} }, {message}, {error: message}]) {
      await assert.rejects(translateWithOpenAICompat({provider, texts: ['Hello'], targetLanguage: 'ja'}),
        {code: rejected ? 'CONTENT_REJECTED' : 'HTTP_ERROR', status: 500});
    }
  }
});

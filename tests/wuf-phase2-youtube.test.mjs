import test from 'node:test';
import assert from 'node:assert/strict';

import {
  chooseBestCaptionTrack,
  hasAutoTranslation,
  isAsrTrack,
  splitLongSubtitleCue,
  heuristicMergeAsr,
  parseCaptionResponse,
  parseYouTubeTimedTextXml,
  planSubtitleWindowBatch,
} from '../dist/wuf/index.js';

test('YouTube Caption Selection: respects strict priority order', () => {
  const tracks = [
    { languageCode: 'en', kind: 'asr' },
    { languageCode: 'en', kind: undefined },
    { languageCode: 'zh-Hans', kind: undefined },
    { languageCode: 'zh-TW', kind: undefined },
  ];

  // 1. Exact target match (zh-TW) -> native passthrough
  const choiceTw = chooseBestCaptionTrack(tracks, null, 'zh-TW');
  assert.equal(choiceTw.track?.languageCode, 'zh-TW');
  assert.equal(choiceTw.action, 'switch-to-native');
  assert.equal(choiceTw.nativeMode, 'passthrough');

  // 2. Simplified Chinese manual when target is zh-TW -> switch-to-native + opencc-if-enabled
  const tracksNoTw = tracks.filter(t => t.languageCode !== 'zh-TW');
  const choiceHans = chooseBestCaptionTrack(tracksNoTw, null, 'zh-TW');
  assert.equal(choiceHans.track?.languageCode, 'zh-Hans');
  assert.equal(choiceHans.action, 'switch-to-native');
  assert.equal(choiceHans.nativeMode, 'opencc-if-enabled');

  // 3. Manual English fallback when no Chinese tracks exist
  const tracksOnlyEn = tracks.filter(t => t.languageCode === 'en');
  const choiceEn = chooseBestCaptionTrack(tracksOnlyEn, null, 'zh-TW');
  assert.equal(choiceEn.track?.languageCode, 'en');
  assert.equal(choiceEn.track?.kind, undefined); // Must be manual, not ASR
});

test('YouTube Caption Selection: native Chinese variants, originalAudioLang, active manual, ASR fallback, and tlang detection', () => {
  // isAsrTrack detects vssId 'a.' prefix even without kind='asr'
  assert.equal(isAsrTrack({ languageCode: 'en', vssId: 'a.en' }), true);
  assert.equal(isAsrTrack({ languageCode: 'en', vssId: '.en' }), false);

  // hasAutoTranslation detects both translationLanguage object and translationLanguageCode string
  assert.equal(hasAutoTranslation({ languageCode: 'en', translationLanguage: { languageCode: 'zh-Hant' } }), true);
  assert.equal(hasAutoTranslation({ languageCode: 'en', translationLanguageCode: 'zh-Hant' }), true);
  assert.equal(hasAutoTranslation({ languageCode: 'en', translationLanguage: {} }), false);
  assert.equal(hasAutoTranslation({ languageCode: 'en', translationLanguage: { languageCode: '' } }), false);
  assert.equal(hasAutoTranslation({ languageCode: 'en', translationLanguage: { languageCode: undefined } }), false);
  assert.equal(hasAutoTranslation({ languageCode: 'en' }), false);

  // Traditional manual priority: zh-TW > zh-Hant > zh-HK > zh-CN > zh-Hans > zh
  const hantOverHk = chooseBestCaptionTrack(
    [{ languageCode: 'zh-HK' }, { languageCode: 'zh-Hant' }, { languageCode: 'zh-CN' }],
    null,
    'zh-TW',
  );
  assert.equal(hantOverHk.track?.languageCode, 'zh-Hant');
  assert.equal(hantOverHk.action, 'switch-to-native');
  assert.equal(hantOverHk.nativeMode, 'passthrough');

  const cnOverHans = chooseBestCaptionTrack(
    [{ languageCode: 'zh' }, { languageCode: 'zh-Hans' }, { languageCode: 'zh-CN' }],
    { languageCode: 'zh-CN' },
    'zh-TW',
  );
  assert.equal(cnOverHans.track?.languageCode, 'zh-CN');
  assert.equal(cnOverHans.action, 'skip');
  assert.equal(cnOverHans.nativeMode, 'opencc-if-enabled');

  // Simplified target (zh-CN) uses passthrough for simplified tracks
  const simpTarget = chooseBestCaptionTrack(
    [{ languageCode: 'zh-Hans' }, { languageCode: 'zh-TW' }],
    null,
    'zh-CN',
  );
  assert.equal(simpTarget.track?.languageCode, 'zh-Hans');
  assert.equal(simpTarget.action, 'switch-to-native');
  assert.equal(simpTarget.nativeMode, 'passthrough');

  // Active track with YT auto-translate (`translationLanguage`) must NEVER be treated as same track
  const tlangSwitch = chooseBestCaptionTrack(
    [{ languageCode: 'en', vssId: '.en' }],
    { languageCode: 'en', vssId: '.en', translationLanguage: { languageCode: 'zh-Hant' } },
    'zh-TW',
  );
  assert.equal(tlangSwitch.action, 'switch');
  assert.equal(tlangSwitch.track?.languageCode, 'en');

  // vssId mismatch forces switch even when languageCode matches
  const vssSwitch = chooseBestCaptionTrack(
    [{ languageCode: 'zh-TW', vssId: '.zh-TW.1' }],
    { languageCode: 'zh-TW', vssId: '.zh-TW' },
    'zh-TW',
  );
  assert.equal(vssSwitch.action, 'switch-to-native');

  // Creator original-language manual beats manual English
  const origManualBeatsEn = chooseBestCaptionTrack(
    [{ languageCode: 'en' }, { languageCode: 'ja' }],
    { languageCode: 'en' },
    'zh-TW',
    { originalAudioLang: 'ja' },
  );
  assert.equal(origManualBeatsEn.track?.languageCode, 'ja');
  assert.equal(origManualBeatsEn.action, 'switch');

  // Already-active non-ASR manual track is kept when no native target / origAudioLang match
  const keepActiveManual = chooseBestCaptionTrack(
    [{ languageCode: 'en' }, { languageCode: 'fr' }],
    { languageCode: 'fr' },
    'zh-TW',
  );
  assert.equal(keepActiveManual.track?.languageCode, 'fr');
  assert.equal(keepActiveManual.action, 'noop');

  // defaultCaptionTrackIndex manual beats manual English when no active manual
  const defaultManualBeatsEn = chooseBestCaptionTrack(
    [{ languageCode: 'en' }, { languageCode: 'ko' }],
    null,
    'zh-TW',
    { defaultCaptionTrackIndex: 1 },
  );
  assert.equal(defaultManualBeatsEn.track?.languageCode, 'ko');
  assert.equal(defaultManualBeatsEn.action, 'switch');

  // Creator manual ALWAYS beats ASR (even Chinese ASR)
  const manualBeatsChineseAsr = chooseBestCaptionTrack(
    [{ languageCode: 'zh-Hans', kind: 'asr' }, { languageCode: 'ja' }],
    null,
    'zh-TW',
  );
  assert.equal(manualBeatsChineseAsr.track?.languageCode, 'ja');
  assert.equal(manualBeatsChineseAsr.action, 'switch');

  // Chinese ASR fallback (when NO manual tracks exist) -> no LLM (opencc-if-enabled / passthrough)
  const zhAsrOnly = chooseBestCaptionTrack(
    [{ languageCode: 'zh-Hans', kind: 'asr' }],
    null,
    'zh-TW',
  );
  assert.equal(zhAsrOnly.track?.languageCode, 'zh-Hans');
  assert.equal(zhAsrOnly.action, 'switch-to-native');
  assert.equal(zhAsrOnly.nativeMode, 'opencc-if-enabled');

  const zhTwAsrActive = chooseBestCaptionTrack(
    [{ languageCode: 'zh-TW', vssId: 'a.zh-TW' }],
    { languageCode: 'zh-TW', vssId: 'a.zh-TW' },
    'zh-TW',
  );
  assert.equal(zhTwAsrActive.action, 'skip');
  assert.equal(zhTwAsrActive.nativeMode, 'passthrough');

  // Non-Chinese ASR fallback: originalAudioLang > defaultCaptionTrackIndex > single ASR > none
  const asrOrig = chooseBestCaptionTrack(
    [{ languageCode: 'en', kind: 'asr' }, { languageCode: 'ja', kind: 'asr' }],
    null,
    'zh-TW',
    { originalAudioLang: 'ja' },
  );
  assert.equal(asrOrig.track?.languageCode, 'ja');
  assert.equal(asrOrig.action, 'switch');

  const asrDefault = chooseBestCaptionTrack(
    [{ languageCode: 'en', kind: 'asr' }, { languageCode: 'ja', kind: 'asr' }],
    null,
    'zh-TW',
    { defaultCaptionTrackIndex: 0 },
  );
  assert.equal(asrDefault.track?.languageCode, 'en');
  assert.equal(asrDefault.action, 'switch');

  const asrAmbiguous = chooseBestCaptionTrack(
    [{ languageCode: 'en', kind: 'asr' }, { languageCode: 'ja', kind: 'asr' }],
    null,
    'zh-TW',
  );
  assert.equal(asrAmbiguous.action, 'none');
});

test('YouTube Cue Splitting: 24-character word boundary snapping without mid-word cuts', () => {
  const longSentence = '這是一段非常長的繁體中文字幕測試文本，必須在自然語意邊界被切開而不能隨機截斷。';
  const pieces = splitLongSubtitleCue(0, 10000, longSentence, [0, 2000, 5000, 8000], 24, 1200);

  assert.ok(pieces.length >= 2, 'Should be split into multiple sequential cues');
  let prevEnd = 0;
  for (const piece of pieces) {
    assert.ok(piece.text.length <= 24 || pieces.length === 1);
    assert.ok(piece.startMs >= prevEnd, 'Timeline must be monotonic');
    assert.ok(piece.endMs > piece.startMs, 'Cue duration must be positive');
    prevEnd = piece.endMs;
  }
});

test('YouTube ASR Heuristic Merge: bounds sentences and prevents timeline drift', () => {
  const rawSegments = [
    { text: 'Hello', startMs: 0, endMs: 500 },
    { text: 'everyone', startMs: 550, endMs: 900 },
    { text: 'welcome', startMs: 950, endMs: 1400 },
    { text: 'back.', startMs: 1450, endMs: 1800 },
  ];

  const merged = heuristicMergeAsr(rawSegments, 'auto');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'Hello everyone welcome back.');
  assert.equal(merged[0].startMs, 0);
  assert.equal(merged[0].endMs, 1800);
});

test('YouTube TimedText XML & Mixed Payload: parses XML and JSON3 seamlessly', () => {
  const xmlPayload = `
    <?xml version="1.0" encoding="utf-8" ?>
    <transcript>
      <text start="1.5" dur="3.0">Hello &amp; welcome to the channel!</text>
      <text start="5.0" dur="2.5">&gt;&gt; In this video we explore AI.</text>
    </transcript>
  `;
  const xmlSegs = parseYouTubeTimedTextXml(xmlPayload);
  assert.equal(xmlSegs.length, 2);
  assert.equal(xmlSegs[0].startMs, 1500);
  assert.equal(xmlSegs[0].endMs, 4500);
  assert.equal(xmlSegs[0].text, 'Hello & welcome to the channel!');
  assert.equal(xmlSegs[1].startMs, 5000);
  assert.equal(xmlSegs[1].endMs, 7500);
  assert.equal(xmlSegs[1].text, 'In this video we explore AI.');

  // TTML <p t=".."> format
  const ttmlPayload = `
    <timedtext>
      <body>
        <p t="1000" d="2000">Line one</p>
        <p t="3500" d="1500">Line two</p>
      </body>
    </timedtext>
  `;
  const ttmlSegs = parseCaptionResponse(ttmlPayload);
  assert.equal(ttmlSegs.length, 2);
  assert.equal(ttmlSegs[0].text, 'Line one');
  assert.equal(ttmlSegs[0].startMs, 1000);
  assert.equal(ttmlSegs[0].endMs, 3000);

  // JSON3 format via parseCaptionResponse
  const jsonPayload = JSON.stringify({
    events: [
      { tStartMs: 200, dDurationMs: 800, segs: [{ utf8: 'JSON segment' }] }
    ]
  });
  const jsonSegs = parseCaptionResponse(jsonPayload);
  assert.equal(jsonSegs.length, 1);
  assert.equal(jsonSegs[0].text, 'JSON segment');
  assert.equal(jsonSegs[0].startMs, 200);
  assert.equal(jsonSegs[0].endMs, 1000);
});

test('YouTube Lookahead Batch Planning: triggers prefetch window when within lead time', () => {
  const segments = [
    { text: 'Window 0 seg', startMs: 5000, endMs: 8000 },
    { text: 'Window 1 seg', startMs: 32000, endMs: 35000 },
  ];

  // At 5s (remaining = 25s, lead = 10s) -> no prefetch
  const early = planSubtitleWindowBatch(segments, 5, 30, 10, new Set());
  assert.equal(early.windowIndex, 0);
  assert.equal(early.prefetchWindowIndex, null);

  // At 22s (remaining = 8s, lead = 10s) -> prefetch window 1!
  const late = planSubtitleWindowBatch(segments, 22, 30, 10, new Set());
  assert.equal(late.windowIndex, 0);
  assert.equal(late.prefetchWindowIndex, 1);

  // If window 1 is already translated, prefetchWindowIndex should be null
  const already = planSubtitleWindowBatch(segments, 22, 30, 10, new Set([1]));
  assert.equal(already.prefetchWindowIndex, null);
});

test('YouTube ASR Mapping: merges source segments into coherent sentence with rolling segment dedup keys', () => {
  const rawSegments = [
    { text: 'That', startMs: 1000, endMs: 1300 },
    { text: 'means', startMs: 1350, endMs: 1700 },
    { text: 'we had to', startMs: 1750, endMs: 2400 },
  ];

  const merged = heuristicMergeAsr(rawSegments, 'en');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'That means we had to');
  assert.equal(merged[0].sourceSegs.length, 3);

  // Simulate Shinkansen-style captionMap mapping
  const cache = new Map();
  const tr = '這表示我們必須';
  const norm = s => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  const firstKey = norm(merged[0].sourceSegs[0].text);
  cache.set(firstKey, tr);
  for (let k = 1; k < merged[0].sourceSegs.length; k++) {
    const kKey = norm(merged[0].sourceSegs[k].text);
    if (kKey !== firstKey) cache.set(kKey, '');
  }

  // Segment 0 displays full translated sentence
  assert.equal(cache.get('that'), '這表示我們必須');
  // Subsequent rolling segments display empty string to prevent duplicate text
  assert.equal(cache.get('means'), '');
  assert.equal(cache.get('we had to'), '');
});

test('YouTube Subtitle In-Place Replacement: ensures segments are replaced per-segment without merging into giant blob', () => {
  // Mock DOM structure representing YouTube caption window with 3 separate lines
  class MockCaptionSegment {
    constructor(text) {
      this.textContent = text;
      this.attributes = new Map();
      this.isConnected = true;
    }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
  }

  const seg1 = new MockCaptionSegment('Sentence one.');
  const seg2 = new MockCaptionSegment('Sentence two.');
  const seg3 = new MockCaptionSegment('Sentence three.');
  const segments = [seg1, seg2, seg3];

  const cache = new Map();
  cache.set('sentence one.', '第一句話。');
  cache.set('sentence two.', '第二句話。');
  cache.set('sentence three.', '第三句話。');

  const norm = s => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  // Test per-segment replacement
  for (const seg of segments) {
    const key = norm(seg.textContent);
    if (cache.has(key)) {
      seg.setAttribute('data-wuf-translated-text', cache.get(key));
      seg.textContent = cache.get(key);
    }
  }

  assert.equal(seg1.textContent, '第一句話。');
  assert.equal(seg2.textContent, '第二句話。');
  assert.equal(seg3.textContent, '第三句話。');
  assert.notEqual(seg1.textContent, '第一句話。 第二句話。 第三句話。');
});

test('caption timestamps and text survive XML attribute permutations and JSON3 conversion', () => {
  for (const start of [0, 1, 999, 32045]) for (const dur of [1, 999, 3210]) {
    const expected = parseCaptionResponse({events: [{
      tStartMs: start, dDurationMs: dur, segs: [{utf8: 'A 😀 &lt; <x>'}],
    }]});
    for (const [tag, from, length] of [
      ['text', 'start="' + start / 1000 + '"', 'dur="' + dur / 1000 + '"'],
      ['p', 't="' + start + '"', 'd="' + dur + '"'],
    ]) for (const attrs of [[from, length], [length, from]]) {
      for (const emoji of ['&#128512;', '&#x1F600;']) {
        const xml = `<${tag} id="7" ${attrs.join(' ')}><s>A ${emoji} &amp;lt; &lt;x&gt;</s></${tag}>`;
        assert.deepEqual(parseCaptionResponse(xml), expected, xml);
      }
    }
  }
});

test('invalid timestamps cannot poison neighboring captions', () => {
  const valid = { tStartMs: 42, segs: [{utf8: 'ok'}] };
  for (const bad of [NaN, Infinity, -1, 1e100]) {
    const events = [null, {...valid, tStartMs: bad}, {...valid, dDurationMs: bad, segs: [null, ...valid.segs]}];
    assert.deepEqual(parseCaptionResponse({events}), parseCaptionResponse({events: [valid]}));
    const xml = `<text start="${bad}">bad</text><text start="0.042" dur="${bad}">ok</text>`;
    assert.deepEqual(parseCaptionResponse(xml), parseCaptionResponse('<text start="0.042">ok</text>'));
  }
});

test('ASR whitespace insertion preserves sentence timing and source ownership', () => {
  for (const lang of ['en', 'zh-TW', 'ja']) for (const gap of [0, 100, 1199, 1200, 3999, 4000]) {
    const rows = [{text: 'A', startMs: 0}, {text: 'B.', startMs: gap}, {text: 'C', startMs: gap + 500}];
    const expected = heuristicMergeAsr(rows, lang);
    for (let i = 0; i <= rows.length; i++) {
      const input = rows.slice();
      input.splice(i, 0, {text: ' \n\t', startMs: rows[i]?.startMs ?? gap + 600});
      const merged = heuristicMergeAsr(input, lang);
      assert.deepEqual(merged, expected);
      assert.deepEqual(merged.flatMap(s => s.sourceSegs), rows);
    }
  }
  assert.deepEqual(heuristicMergeAsr([{text: ' ', startMs: 0}]), []);
});

test('nested ASR ends preserve coverage until the next sentence boundary', () => {
  for (const outer of [1000, 5000, 9000]) for (const inner of [300, 800, 2000]) {
    const rows = [{text: 'A', startMs: 0, endMs: outer}, {text: 'B', startMs: 200, endMs: inner}];
    assert.equal(heuristicMergeAsr(rows)[0].endMs, Math.max(outer, inner));
    rows.push({text: 'C', startMs: 3500, endMs: 4000});
    const merged = heuristicMergeAsr(rows);
    assert.equal(merged.length, 3500 - Math.max(outer, inner) >= 2500 ? 2 : 1);
    rows[1].text = 'B.';
    assert.equal(heuristicMergeAsr(rows)[0].endMs, 3500 - Math.max(outer, inner) >= 2500 ? Math.max(outer, inner) : 3500);
  }
});

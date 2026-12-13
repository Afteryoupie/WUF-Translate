import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createActiveSentenceLookup, findPrepaintSnapMs, getCurrentWatchVideoId,
  selectNextSubtitleSentence,
} from '../dist/wuf/index.js';

test('all two-cue timelines agree with half-open rendering, prepaint, and scheduling', () => {
  const intervals = [];
  for (let startMs = 0; startMs < 4; startMs++)
    for (let endMs = startMs + 1; endMs <= 4; endMs++)
      intervals.push({ startMs, endMs });

  for (const a of intervals) for (const b of intervals) {
    const cues = [a, { ...b }];
    const lookup = createActiveSentenceLookup(cues);
    for (let now = -1; now <= 5; now += 0.5) {
      const covering = cues.filter(c => c.startMs <= now && now < c.endMs)
        .sort((x, y) => y.startMs - x.startMs);
      const upcoming = cues.filter(c => c.startMs > now).sort((x, y) => x.startMs - y.startMs);
      assert.equal(lookup(now), covering[0]);
      const snap = upcoming.find(c => c.startMs <= now + 1);
      assert.equal(findPrepaintSnapMs(cues, now, 1), covering.length ? null : snap?.startMs ?? null);
      for (let mask = 0; mask < 4; mask++) {
        const pending = c => Boolean(mask & (c === a ? 1 : 2));
        assert.equal(selectNextSubtitleSentence(cues, now, 1, pending),
          [...covering, ...upcoming].find(pending));
      }
    }
  }
});

test('YouTube video identity survives route and query changes', () => {
  for (const id of ['a', '0', '_', '-', 'Mixed_Case-123']) {
    for (const route of ['shorts', 'live', 'embed']) {
      for (const suffix of ['', '/', '/extra']) {
        const pathname = '/' + route + '/' + id + suffix;
        assert.equal(getCurrentWatchVideoId({ pathname, search: '?feature=share' }), id);
        assert.equal(getCurrentWatchVideoId({ pathname, search: '?v=watch-' + id }), 'watch-' + id);
      }
    }
  }
});

test('near-uniform seeks need a bounded local check even on long tracks', () => {
  for (const length of [1024, 16384]) {
    let reads = 0;
    const cues = Array.from({ length }, (_, i) => ({
      startMs: i * 500 + i % 3, get endMs() { reads++; return i * 500 + 450; },
    }));
    const lookup = createActiveSentenceLookup(cues);
    for (const i of [length - 2, 3, length >> 1, 0]) {
      reads = 0;
      assert.equal(lookup(i * 500 + 20), cues[i]);
      assert.ok(reads <= 4, 'end timestamp reads: ' + reads);
    }
  }
});

test('display windows preserve coverage, stable ties and exact next boundaries after appends and seeks', async () => {
  const { displayCueWindow } = await import('../dist/wuf/index.js');
  const cues = [];
  for (const [startMs, endMs] of [[20,30],[0,10],[20,40],[11,15],[3,35],[0,9]]) {
    cues.push({ startMs, endMs, text: String(cues.length) });
    for (const t of [40, 0, 10, 11, 30, 9.5, 19, 20, 12, 35, -1]) for (const lead of [0, 1, 15]) {
      const now = findPrepaintSnapMs(cues, t, lead) ?? t;
      const active = rows => rows.filter(c => c.startMs <= now && now < c.endMs).sort((a,b) => b.startMs-a.startMs);
      const expected = Math.min(...cues.flatMap(c => [c.startMs, c.endMs]).filter(x => x > now));
      const result = displayCueWindow(cues, t, lead);
      assert.equal(result.nowMs, now);
      assert.deepEqual(active(result.cues), active(cues));
      assert.equal(result.nextBoundaryMs, expected);
    }
  }
  assert.equal(displayCueWindow([], 0, 150).nextBoundaryMs, Infinity);
});

test('display queries skip expired cues and avoid rescanning after an ordered append', async () => {
  const { displayCueWindow } = await import('../dist/wuf/index.js');
  let reads = 0;
  const cues = Array.from({length: 10000}, (_, i) => ({
    get startMs() { reads++; return i * 1000; }, endMs: i * 1000 + 900, text: String(i),
  }));
  displayCueWindow(cues, 0, 150);
  reads = 0;
  cues.push({ startMs: 10000000, endMs: 10001000, text: 'last' });
  assert.equal(displayCueWindow(cues, 9999950, 150).cues[0].text, 'last');
  assert.ok(reads < 64, String(reads));
});

test('reverse-order bulk display initialization avoids quadratic insertion work', async () => {
  const { displayCueWindow } = await import('../dist/wuf/index.js');
  let reads = 0;
  const rows = Array.from({length: 1024}, (_, i) => ({
    get startMs() { reads++; return 1023 - i; }, endMs: 1024 - i, text: String(i),
  }));
  assert.equal(displayCueWindow(rows, 12, 0).cues[0].text, '1011');
  assert.ok(reads < 50000, String(reads));
});

test('cue splits conserve content and time within the feasible duration budget', async () => {
  const { splitLongSubtitleCue } = await import('../dist/wuf/index.js');
  for (const length of [23, 25, 41, 72]) for (const budget of [2, 3, 4]) for (const extra of [0, 1, 1199]) {
    const text = '字'.repeat(length), start = 123, end = start + budget * 1200 + extra;
    const pieces = splitLongSubtitleCue(start, end, text, [3000, 1200, 2500, 2500, NaN], 10, 1200);
    assert.equal(pieces.map(c => c.text).join(''), text);
    assert.equal(pieces.at(-1).endMs, end);
    for (const [i, cue] of pieces.entries()) {
      assert.equal(cue.startMs, i ? pieces[i-1].endMs : start);
      assert.ok(cue.endMs - cue.startMs >= 1200, JSON.stringify(cue));
    }
  }
});

test('cue boundaries never split graphemes or ASCII identifiers', async () => {
  const { splitLongSubtitleCue } = await import('../dist/wuf/index.js');
  for (const atom of ['e\u0301', '👩‍💻', '🇹🇼', '👍🏾', 'abc_X-39']) {
    for (const count of [7, 11, 15]) for (const limit of [7, 11, 17]) {
      const text = atom.repeat(count);
      const pieces = splitLongSubtitleCue(0, 60000, text, [], limit, 1200);
      assert.equal(pieces.map(c => c.text).join(''), text);
      for (const cue of pieces) assert.equal(cue.text.length % atom.length, 0, cue.text);
      if (atom === 'abc_X-39') assert.equal(pieces.length, 1);
    }
  }
});

test('onset cursor selects the first eligible timestamp under the linear timing rule', async () => {
  const { splitLongSubtitleCue } = await import('../dist/wuf/index.js');
  for (const text of ['字幕'.repeat(75), 'Hello world! '.repeat(12), '你好，這是字幕。'.repeat(20)]) {
    for (const duration of [7200, 15432, 28000]) for (const stride of [333, 999, 3100]) {
      const starts = Array.from({ length: 100 }, (_, i) => (99-i) * stride);
      const pieces = splitLongSubtitleCue(0, duration, text, starts, 20, 1200);
      const weights = pieces.map(c => c.text.replace(/\s/g, '').length);
      const sum = values => values.reduce((a,b) => a+b, 0);
      const sorted = [...starts].reverse();
      for (let i = 1; i < pieces.length; i++) {
        const ideal = Math.round(duration * sum(weights.slice(0,i)) / sum(weights));
        const low = pieces[i-1].startMs + 1200;
        const high = duration - (pieces.length-i) * 1200;
        const snap = sorted.find(t => t >= low && t <= high && Math.abs(t-ideal) <= 1200);
        assert.equal(pieces[i].startMs, snap ?? Math.max(low, Math.min(high, ideal)));
      }
    }
  }
});

test('display membership agrees with pairwise ID and fallback matching after each append', async () => {
  const { hasDisplayCue } = await import('../dist/wuf/index.js');
  const variants = [];
  for (const sentenceId of [undefined, '', 'id:1', 'other']) for (const startMs of [0, 1])
    for (const sourceText of ['a', 'a:b', undefined]) variants.push({sentenceId, startMs, sourceText});
  for (const first of variants) for (const second of variants) {
    const cues = [];
    for (const row of [first, second]) {
      cues.push(row);
      for (const {sentenceId, startMs, sourceText} of variants) {
        if (sourceText === undefined) continue;
        const expected = cues.some(c => sentenceId !== undefined && c.sentenceId !== undefined
          ? sentenceId === c.sentenceId : startMs === c.startMs && sourceText === c.sourceText);
        assert.equal(hasDisplayCue(cues, startMs, sourceText, sentenceId), expected);
      }
    }
    cues.length = 0;
    assert.equal(hasDisplayCue(cues, 0, 'a'), false);
  }
});

test('forward membership defers text reads until a seek and still checks IDs', async () => {
  const { hasDisplayCue } = await import('../dist/wuf/index.js');
  const rows = [];
  let reads = 0;
  for (let i = 0; i < 1000; i++) {
    assert.equal(hasDisplayCue(rows, i, 'line', String(i)), false);
    rows.push({startMs: i, sentenceId: i % 2 ? String(i) : undefined, get sourceText() { reads++; return 'line'; }});
  }
  assert.ok(hasDisplayCue(rows, 1001, 'other', '99'));
  assert.equal(reads, 0);
  assert.ok(hasDisplayCue(rows, 0, 'line', 'new'));
  rows.push({startMs: 4, sourceText: 'late'});
  assert.ok(hasDisplayCue(rows, 999, 'line'));
  assert.ok(hasDisplayCue(rows, 4, 'late'));
  assert.ok(reads <= 1000);
});

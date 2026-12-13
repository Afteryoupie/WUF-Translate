import { stripSpeakerPrefix } from './subtitle-decisions.ts';

export const WUF_ASR_CUE_MAX_CHARS = 24;
export const WUF_ASR_CUE_MIN_PIECE_MS = 1200;
export const WUF_ASR_LAST_CUE_FALLBACK_MS = 1500;

export interface CaptionTrackInfo {
  languageCode: string;
  kind?: string;
  baseUrl?: string;
  name?: { simpleText?: string } | string;
  vssId?: string;
  isTranslatable?: boolean;
  translationLanguage?: { languageCode?: string; languageName?: unknown } | string | null;
  translationLanguageCode?: string;
}

export interface CaptionTrackHints {
  preferEnglishAsr?: boolean;
  originalAudioLang?: string;
  defaultCaptionTrackIndex?: number;
}

export type NativeSubtitleMode = 'passthrough' | 'opencc-if-enabled';

export interface ChosenCaptionTrackResult {
  track?: CaptionTrackInfo;
  sourceLanguage?: string;
  action: 'skip' | 'switch-to-native' | 'switch' | 'noop' | 'none';
  nativeMode?: NativeSubtitleMode;
}

function normalizeLangCode(code: string | undefined): string {
  return (code || '').trim().toLowerCase().replace(/_/g, '-');
}

function baseLang(code: string | undefined): string {
  return normalizeLangCode(code).split('-')[0] || '';
}

function isTraditionalChineseCode(code: string | undefined): boolean {
  const norm = normalizeLangCode(code);
  return (
    norm === 'zh-tw' ||
    norm === 'zh-hant' ||
    norm === 'zh-hk' ||
    norm === 'zh-mo' ||
    norm.startsWith('zh-hant-')
  );
}

export function isAsrTrack(track: CaptionTrackInfo): boolean {
  return (
    (track.kind || '').toLowerCase() === 'asr' ||
    Boolean(track.vssId?.startsWith('a.'))
  );
}

export function hasAutoTranslation(track: CaptionTrackInfo | null | undefined): boolean {
  if (!track) return false;
  if (
    typeof track.translationLanguageCode === 'string' &&
    track.translationLanguageCode.trim().length > 0
  ) {
    return true;
  }
  const tl = track.translationLanguage;
  if (!tl) return false;
  if (typeof tl === 'string') return tl.trim().length > 0;
  if (typeof tl === 'object') {
    if (typeof tl.languageCode === 'string') {
      return tl.languageCode.trim().length > 0;
    }
    return Object.values(tl).some(v =>
      typeof v === 'string'
        ? v.trim().length > 0
        : v !== null &&
          v !== undefined &&
          (typeof v !== 'object' || Object.keys(v as Record<string, unknown>).length > 0),
    );
  }
  return false;
}

function isSameTrack(
  a: CaptionTrackInfo | null | undefined,
  b: CaptionTrackInfo | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (hasAutoTranslation(a) || hasAutoTranslation(b)) return false;
  if (a === b) return true;
  if (a.vssId && b.vssId && a.vssId !== b.vssId) return false;
  return (
    normalizeLangCode(a.languageCode) === normalizeLangCode(b.languageCode) &&
    Boolean(isAsrTrack(a)) === Boolean(isAsrTrack(b))
  );
}

function pickChineseTrack(
  candidates: CaptionTrackInfo[],
  targetLower: string,
): { track: CaptionTrackInfo; nativeMode: NativeSubtitleMode } | null {
  const zhCandidates = candidates.filter(t => baseLang(t.languageCode) === 'zh');
  if (zhCandidates.length === 0) return null;

  const isTraditionalTarget = isTraditionalChineseCode(targetLower);

  const exact = zhCandidates.find(t => normalizeLangCode(t.languageCode) === targetLower);
  if (exact) {
    return {
      track: exact,
      nativeMode:
        isTraditionalTarget && !isTraditionalChineseCode(exact.languageCode)
          ? 'opencc-if-enabled'
          : 'passthrough',
    };
  }

  const findByCode = (code: string) =>
    zhCandidates.find(t => normalizeLangCode(t.languageCode) === code);

  const tradTrack =
    findByCode('zh-tw') ||
    findByCode('zh-hant') ||
    findByCode('zh-hk') ||
    zhCandidates.find(t => isTraditionalChineseCode(t.languageCode));

  const simpTrack =
    findByCode('zh-cn') ||
    findByCode('zh-hans') ||
    findByCode('zh') ||
    zhCandidates.find(t => !isTraditionalChineseCode(t.languageCode));

  if (isTraditionalTarget) {
    if (tradTrack) return { track: tradTrack, nativeMode: 'passthrough' };
    if (simpTrack) return { track: simpTrack, nativeMode: 'opencc-if-enabled' };
  } else {
    if (simpTrack) return { track: simpTrack, nativeMode: 'passthrough' };
    if (tradTrack) return { track: tradTrack, nativeMode: 'passthrough' };
  }
  return null;
}

/** Extracts the active YouTube video ID from watch query (`?v=`) or `/shorts|/embed|/live` paths. */
export function getCurrentWatchVideoId(
  loc: Pick<Location, 'search' | 'pathname'> | undefined = globalThis.location,
): string {
  try {
    if (!loc) return '';
    const v = new URLSearchParams(loc.search || '').get('v');
    if (v) return v;
    const match = (loc.pathname || '').match(/^\/(?:shorts|embed|live)\/([^/?#]+)/);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

/**
 * Selects the optimal YouTube caption track following WUF priority rules:
 * 1. Native target manual (for zh targets: Traditional > Simplified/generic, never LLM-translated)
 * 2. Creator original-language manual
 * 3. Other creator manual (already-active non-tlang manual > defaultCaptionTrackIndex > en > first)
 * 4. ASR fallback ONLY when no manual track exists (Chinese ASR -> native/OpenCC; else orig > default > single)
 */
export function chooseBestCaptionTrack(
  tracks: CaptionTrackInfo[],
  activeTrack: CaptionTrackInfo | null | undefined,
  targetLanguage: string = 'zh-TW',
  hints?: CaptionTrackHints | boolean,
): ChosenCaptionTrackResult {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return { action: 'none' };
  }

  const normalizedHints: CaptionTrackHints =
    hints && typeof hints === 'object' ? hints : {};
  const targetLower = normalizeLangCode(targetLanguage || 'zh-TW');
  const targetBase = baseLang(targetLower);

  const manualTracks = tracks.filter(t => !isAsrTrack(t));
  const asrTracks = tracks.filter(t => isAsrTrack(t));

  // 1. Native target manual track
  if (targetBase === 'zh') {
    const zhManual = pickChineseTrack(manualTracks, targetLower);
    if (zhManual) {
      return {
        track: zhManual.track,
        sourceLanguage: zhManual.track.languageCode,
        action: isSameTrack(activeTrack, zhManual.track) ? 'skip' : 'switch-to-native',
        nativeMode: zhManual.nativeMode,
      };
    }
  } else {
    const exactManual = manualTracks.find(
      t => normalizeLangCode(t.languageCode) === targetLower,
    );
    if (exactManual) {
      return {
        track: exactManual,
        sourceLanguage: exactManual.languageCode,
        action: isSameTrack(activeTrack, exactManual) ? 'skip' : 'switch-to-native',
        nativeMode: 'passthrough',
      };
    }
  }

  // 2. Creator original-language manual track
  const origBase = baseLang(normalizedHints.originalAudioLang);
  if (origBase) {
    const manualOrig = manualTracks.find(t => baseLang(t.languageCode) === origBase);
    if (manualOrig) {
      return {
        track: manualOrig,
        sourceLanguage: manualOrig.languageCode,
        action: isSameTrack(activeTrack, manualOrig) ? 'noop' : 'switch',
      };
    }
  }

  // 3. Other creator manual tracks (always beat ASR)
  if (manualTracks.length > 0) {
    // 3a. Keep already-active non-ASR manual track if not YT auto-translated
    if (activeTrack && !isAsrTrack(activeTrack) && !hasAutoTranslation(activeTrack)) {
      const activeManual = manualTracks.find(t => isSameTrack(activeTrack, t));
      if (activeManual) {
        return {
          track: activeManual,
          sourceLanguage: activeManual.languageCode,
          action: 'noop',
        };
      }
    }

    // 3b. Default caption track if manual
    if (
      typeof normalizedHints.defaultCaptionTrackIndex === 'number' &&
      normalizedHints.defaultCaptionTrackIndex >= 0 &&
      normalizedHints.defaultCaptionTrackIndex < tracks.length
    ) {
      const defaultTrack = tracks[normalizedHints.defaultCaptionTrackIndex];
      if (defaultTrack && !isAsrTrack(defaultTrack)) {
        return {
          track: defaultTrack,
          sourceLanguage: defaultTrack.languageCode,
          action: isSameTrack(activeTrack, defaultTrack) ? 'noop' : 'switch',
        };
      }
    }

    // 3c. Manual English track
    const manualEnglish = manualTracks.find(t => baseLang(t.languageCode) === 'en');
    if (manualEnglish) {
      return {
        track: manualEnglish,
        sourceLanguage: manualEnglish.languageCode,
        action: isSameTrack(activeTrack, manualEnglish) ? 'noop' : 'switch',
      };
    }

    // 3d. First available manual track
    const firstManual = manualTracks[0];
    return {
      track: firstManual,
      sourceLanguage: firstManual.languageCode,
      action: isSameTrack(activeTrack, firstManual) ? 'noop' : 'switch',
    };
  }

  // 4. ASR fallback (ONLY when manualTracks.length === 0)
  if (targetBase === 'zh') {
    const zhAsr = pickChineseTrack(asrTracks, targetLower);
    if (zhAsr) {
      return {
        track: zhAsr.track,
        sourceLanguage: zhAsr.track.languageCode,
        action: isSameTrack(activeTrack, zhAsr.track) ? 'skip' : 'switch-to-native',
        nativeMode: zhAsr.nativeMode,
      };
    }
  }

  // 4a. ASR matching originalAudioLang
  if (origBase) {
    const origAsr = asrTracks.find(t => baseLang(t.languageCode) === origBase);
    if (origAsr) {
      return {
        track: origAsr,
        sourceLanguage: origAsr.languageCode,
        action: isSameTrack(activeTrack, origAsr) ? 'noop' : 'switch',
      };
    }
  }

  // 4b. ASR with explicit defaultCaptionTrackIndex
  if (
    typeof normalizedHints.defaultCaptionTrackIndex === 'number' &&
    normalizedHints.defaultCaptionTrackIndex >= 0 &&
    normalizedHints.defaultCaptionTrackIndex < tracks.length
  ) {
    const candidate = tracks[normalizedHints.defaultCaptionTrackIndex];
    if (candidate && isAsrTrack(candidate)) {
      return {
        track: candidate,
        sourceLanguage: candidate.languageCode,
        action: isSameTrack(activeTrack, candidate) ? 'noop' : 'switch',
      };
    }
  }

  // 4c. Single unambiguous ASR track
  if (asrTracks.length === 1) {
    const onlyAsr = asrTracks[0];
    return {
      track: onlyAsr,
      sourceLanguage: onlyAsr.languageCode,
      action: isSameTrack(activeTrack, onlyAsr) ? 'noop' : 'switch',
    };
  }

  return { action: 'none' };
}

export interface AsrRawSegment {
  text: string;
  normText?: string;
  startMs: number;
  endMs?: number;
}

export interface MergedAsrSentence {
  text: string;
  startMs: number;
  endMs: number;
  sourceSegs: AsrRawSegment[];
}

const ABBREVIATION_END_RE =
  /\b(?:Dr|Mr|Mrs|Ms|Prof|St|Jr|Sr|vs|etc|e\.g|i\.e)\.$/i;
const SENTENCE_TERMINATOR_RE = /[.!?。！？…]+["'”’)]*$/;

export function heuristicMergeAsr(
  rawSegments: AsrRawSegment[],
  sourceLanguage: string = 'en',
  fallbackTailMs: number = WUF_ASR_LAST_CUE_FALLBACK_MS,
): MergedAsrSentence[] {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) return [];
  const isCjk = /^(ja|zh)/i.test(sourceLanguage);
  const joinSep = isCjk ? '' : ' ';
  const sentences: MergedAsrSentence[] = [];
  let segments: AsrRawSegment[] = [];
  let words: string[] = [];
  let wordCount = 0;
  let latestEnd = -Infinity;

  const flush = (nextStart?: number) => {
    if (!segments.length) return;
    const startMs = segments[0].startMs;
    const last = segments[segments.length - 1];
    const tail = last.endMs !== undefined && last.endMs > last.startMs
      ? latestEnd : Math.max(latestEnd, last.startMs + fallbackTailMs);
    sentences.push({
      text: words.join(joinSep), startMs,
      endMs: Math.max(startMs + 200, nextStart ?? tail),
      sourceSegs: segments,
    });
    segments = [];
    words = [];
    wordCount = 0;
    latestEnd = -Infinity;
  };

  for (const seg of rawSegments) {
    const text = seg.text.trim();
    if (!text) continue;
    const size = isCjk ? Math.ceil(text.length / 2) : text.split(/\s+/).length;
    if (segments.length) {
      const prev = segments[segments.length - 1];
      const prevText = words[words.length - 1];
      const covered = latestEnd > prev.startMs;
      const gap = seg.startMs - (covered ? latestEnd : prev.startMs);
      const longSilence = gap >= (covered ? 2500 : 4000);
      const terminated = SENTENCE_TERMINATOR_RE.test(prevText) && !ABBREVIATION_END_RE.test(prevText);
      if (wordCount + size > 30 || terminated || gap >= (covered ? 2500 : 1200)) {
        flush(longSilence ? undefined : seg.startMs);
      }
    }
    segments.push(seg);
    words.push(text);
    wordCount += size;
    if (seg.endMs !== undefined && seg.endMs > seg.startMs) latestEnd = Math.max(latestEnd, seg.endMs);
  }

  flush();
  return sentences;
}

export interface AsrParsedEntry {
  s: number;
  e: number;
  t: string;
  startIdx?: number;
  endIdx?: number;
  intentionalEmpty?: boolean;
}

export function stripSubtitlePunctuation(text: string): string {
  return String(text || '')
    .replace(/^[，。！？、；：,.!?;:\s]+|[，。！？、；：,.!?;:\s]+$/g, '')
    .trim();
}

export function parseAsrLlmOutput(
  rawText: string,
  segments: AsrRawSegment[],
  windowEndMs: number,
  approvedEmptyIndices: number[] = [],
  stripPunctFn: (s: string) => string = stripSubtitlePunctuation,
): AsrParsedEntry[] {
  const count = segments.length;
  if (count === 0) return [];
  const windowStartMs = segments[0].startMs;
  const clean = String(rawText || '')
    .trim()
    .replace(/^\s*```[^\n]*\n?/, '')
    .replace(/\s*```\s*$/, '')
    .trim();

  if (!clean) {
    throw new Error('ASR response is empty');
  }

  // Legacy JSON format support: [{"s":0,"e":1500,"t":"..."}]
  if (clean.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(clean);
    } catch {
      throw new Error('ASR response invalid legacy JSON');
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error('ASR response empty legacy JSON');
    }
    const items = parsed as Array<{ s?: number; e?: number; t?: string }>;
    const firstS = Number(items[0]?.s);
    const lastE = Number(items[items.length - 1]?.e);
    if (
      !Number.isFinite(firstS) ||
      !Number.isFinite(lastE) ||
      firstS > windowStartMs ||
      lastE < windowEndMs
    ) {
      throw new Error('ASR response has incomplete legacy timeline');
    }
    return items.map(item => ({
      s: Number(item.s),
      e: Number(item.e),
      t: stripPunctFn(String(item.t || '')),
    }));
  }

  const approvedEmptySet = new Set(approvedEmptyIndices);
  const lines = clean.split('\n').filter(l => l.trim().length > 0);
  const entries: AsrParsedEntry[] = [];
  let expectedStart = 0;

  for (const line of lines) {
    const match = line.match(/^\s*(\d+)\s*(?:[-–~]\s*(\d+))?\s*[|｜]\s*(.*?)\s*$/);
    if (!match) {
      throw new Error(`ASR response malformed line: ${line}`);
    }
    let startIdx = Number(match[1]) - 1;
    let endIdx = Number(match[2] || match[1]) - 1;
    if (startIdx < 0 || endIdx < 0) {
      throw new Error('ASR response invalid 0-based start index');
    }
    if (endIdx < startIdx) {
      [startIdx, endIdx] = [endIdx, startIdx];
    }
    if (startIdx >= count) {
      throw new Error('ASR response range starts past segment count');
    }
    endIdx = Math.min(endIdx, count - 1);

    if (startIdx !== expectedStart) {
      throw new Error('ASR response has gap or overlap in segment ranges');
    }

    const rawTranslation = match[3] ?? '';
    const stripped = stripPunctFn(rawTranslation);
    const isApprovedEmpty =
      stripped === '' &&
      startIdx === endIdx &&
      approvedEmptySet.has(startIdx);

    if (stripped === '' && !isApprovedEmpty) {
      throw new Error('ASR response contains unapproved empty translation');
    }

    const s = segments[startIdx].startMs;
    const e =
      endIdx + 1 < count
        ? segments[endIdx + 1].startMs
        : Math.max(s + 200, windowEndMs);

    const entry: AsrParsedEntry = {
      s,
      e,
      t: stripped,
    };
    if (isApprovedEmpty) {
      entry.intentionalEmpty = true;
    }
    entries.push(entry);
    expectedStart = endIdx + 1;
  }

  if (expectedStart !== count) {
    throw new Error('ASR response missing tail segments');
  }

  return entries;
}

export function resolveAsrEntryTimeline(
  entries: AsrParsedEntry[],
  _segments: AsrRawSegment[],
  windowEndMs: number,
): {
  cues: Array<{
    startMs: number;
    endMs: number;
    text: string;
    intentionalEmpty?: boolean;
  }>;
} {
  const cues = entries.map((entry, idx) => {
    const nextStart = idx + 1 < entries.length ? entries[idx + 1].s : windowEndMs;
    return {
      startMs: entry.s,
      endMs: Math.max(entry.s, Math.min(entry.e, nextStart)),
      text: entry.t,
      ...(entry.intentionalEmpty ? { intentionalEmpty: true } : {}),
    };
  });
  return { cues };
}

export interface SplitCuePiece {
  startMs: number;
  endMs: number;
  text: string;
}

/** Duration and grapheme safety take priority over the preferred character limit. */
export function splitLongSubtitleCue(
  startMs: number,
  endMs: number,
  text: string,
  segStarts: number[] = [],
  maxChars: number = WUF_ASR_CUE_MAX_CHARS,
  minPieceMs: number = WUF_ASR_CUE_MIN_PIECE_MS,
): SplitCuePiece[] {
  const clean = String(text || '').trim();
  const totalDuration = endMs - startMs;
  if (!clean || !(maxChars >= 1) || !(minPieceMs > 0) || clean.length <= maxChars || totalDuration < minPieceMs * 2) {
    return [{ startMs, endMs, text: clean }];
  }

  const maxByDuration = Math.floor(totalDuration / minPieceMs);
  const minByLength = Math.ceil(clean.length / maxChars);
  const targetPieces = Math.min(maxByDuration, Math.max(2, minByLength));

  const piecesText = partitionCueText(clean, targetPieces, maxChars, maxByDuration);
  const pieceCount = piecesText.length;
  if (pieceCount === 1) return [{ startMs, endMs, text: clean }];
  const weights = piecesText.map(piece => piece.replace(/\s+/g, '').length);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const validOnsets = (Array.isArray(segStarts) ? segStarts : [])
    .filter(ms => Number.isFinite(ms) && ms > startMs && ms < endMs)
    .sort((a, b) => a - b);

  const boundaries: number[] = [startMs];
  let cumulativeWeight = 0, onsetIndex = 0;

  for (let i = 1; i < pieceCount; i++) {
    cumulativeWeight += weights[i - 1];
    const idealMs = Math.round(
      startMs + (totalDuration * cumulativeWeight) / totalWeight,
    );
    const minAllowed = boundaries[i - 1] + minPieceMs;
    const maxAllowed = endMs - (pieceCount - i) * minPieceMs;

    // Both lower bounds increase, so discarded onsets cannot qualify later.
    const lower = Math.max(minAllowed, idealMs - 1200);
    while (validOnsets[onsetIndex] < lower) onsetIndex++;
    const onset = validOnsets[onsetIndex];
    boundaries.push(onset <= Math.min(maxAllowed, idealMs + 1200)
      ? onset : Math.max(minAllowed, Math.min(maxAllowed, idealMs)));
  }
  boundaries.push(endMs);

  return piecesText.map((pieceText, idx) => ({
    startMs: boundaries[idx],
    endMs: boundaries[idx + 1],
    text: pieceText,
  }));
}

function partitionCueText(
  text: string,
  desiredPieces: number,
  maxChars: number,
  maxPieces: number,
): string[] {
  const n = text.length;
  const boundaries = /[^\x20-\x7e\u4e00-\u9fff]/u.test(text)
    ? new Set(Array.from(new Intl.Segmenter().segment(text), part => part.index)) : null;
  const word = /[A-Za-z0-9_-]/;
  const punctuation = /[，。！？、；：,.!?;:]/;
  const maxBonus = punctuation.test(text) ? 30 : /\s/.test(text) ? 22 : 0;
  const minTailChars = Math.min(6, Math.floor(n / desiredPieces));

  const tryPartition = (pieces: number, enforceMaxChars: boolean): string[] | null => {
    const result: string[] = [];
    let cursor = 0;

    for (let rem = pieces; rem > 1; rem--) {
      const remainingLen = n - cursor;
      const idealLen = Math.round(remainingLen / rem);
      const minCut = cursor + Math.max(minTailChars, remainingLen - (rem - 1) * (enforceMaxChars ? maxChars : n));
      const maxCut = cursor + Math.min(
        enforceMaxChars ? maxChars : remainingLen - minTailChars,
        remainingLen - (rem - 1) * minTailChars,
      );

      if (minCut > maxCut) return null;

      let bestPos = -1;
      let bestScore = -Infinity;

      const ideal = cursor + idealLen;
      // No punctuation bonus exceeds 30. Visit nearer cuts first and keep the earliest tie.
      const radius = Math.max(ideal - minCut, maxCut - ideal);
      for (let d = 0; d <= radius && maxBonus - d >= bestScore; d++) {
        for (const pos of d ? [ideal - d, ideal + d] : [ideal]) {
          if (pos < minCut || pos > maxCut || (boundaries && !boundaries.has(pos))) continue;
          const prev = text[pos - 1], next = text[pos];
          if (word.test(prev) && word.test(next)) continue;
          const bonus = punctuation.test(prev) ? 30 : /\s/.test(next) || /\s/.test(prev) ? 22 : 0;
          const score = bonus - d;
          if (score < bestScore || (score === bestScore && pos >= bestPos)) continue;
          if (text.slice(cursor, pos).trim().length < minTailChars) continue;
          bestScore = score;
          bestPos = pos;
        }
      }
      if (bestPos === -1) return null;
      const piece = text.slice(cursor, bestPos).trim();
      result.push(piece);
      cursor = bestPos;
      while (cursor < n && /\s/.test(text[cursor])) cursor++;
    }

    const tail = text.slice(cursor).trim();
    if (!tail || tail.length < minTailChars) return null;
    if (enforceMaxChars && tail.length > maxChars) return null;
    result.push(tail);
    return result;
  };

  return (
    tryPartition(desiredPieces, true) ||
    (desiredPieces < maxPieces && tryPartition(desiredPieces + 1, true)) ||
    tryPartition(desiredPieces, false) ||
    [text]
  );
}

export interface YouTubeTimedTextEvent {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Array<{ utf8?: string; tOffsetMs?: number }>;
}

function appendCaption(out: AsrRawSegment[], raw: string, startMs: number, duration?: number, fallback?: number) {
  if (!(startMs >= 0 && startMs <= Number.MAX_SAFE_INTEGER)) return;
  const text = stripSpeakerPrefix(raw.replace(/\n+/g, ' '));
  if (!text) return;
  const end = startMs + (duration ?? 0);
  const endMs = end > startMs && end <= Number.MAX_SAFE_INTEGER ? end
    : fallback && startMs <= Number.MAX_SAFE_INTEGER - fallback ? startMs + fallback : undefined;
  out.push({ text, normText: text.toLowerCase(), startMs, ...(endMs !== undefined ? { endMs } : {}) });
}

export function parseYouTubeTimedTextJson3(data: { events?: YouTubeTimedTextEvent[] }): AsrRawSegment[] {
  if (!Array.isArray(data?.events)) return [];
  const out: AsrRawSegment[] = [];
  for (const ev of data.events) {
    if (typeof ev?.tStartMs !== 'number' || !Array.isArray(ev.segs)) continue;
    const raw = ev.segs.map(s => typeof s?.utf8 === 'string' ? s.utf8 : '').join('');
    appendCaption(out, raw, ev.tStartMs, typeof ev.dDurationMs === 'number' ? ev.dDurationMs : undefined);
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

const xmlEntities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntity(entity: string, name: string): string {
  if (name[0] !== '#') return xmlEntities[name];
  const code = Number(name[1] === 'x' ? '0' + name.slice(1) : name.slice(1));
  return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : entity;
}

export function parseYouTubeTimedTextXml(xmlText: string): AsrRawSegment[] {
  if (!xmlText || typeof xmlText !== 'string') return [];
  const out: AsrRawSegment[] = [];
  for (const [tags, start, duration, scale] of [
    [/<text\b([^>]*)>([\s\S]*?)<\/text>/gi, 'start', 'dur', 1000],
    [/<p\b([^>]*)>([\s\S]*?)<\/p>/gi, 't', 'd', 1],
  ] as const) {
    for (const [, attrs, content] of xmlText.matchAll(tags)) {
      let startMs = NaN, durMs = NaN;
      for (const [, key, , value] of attrs.matchAll(/\s(start|dur|t|d)\s*=\s*(["'])(\d+(?:\.\d+)?|\.\d+)\2/gi)) {
        if (key.toLowerCase() === start) startMs = Math.round(Number(value) * scale);
        if (key.toLowerCase() === duration) durMs = Math.round(Number(value) * scale);
      }
      const raw = content.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, decodeEntity);
      appendCaption(out, raw, startMs, durMs, 2000);
    }
    if (out.length) break;
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

export function parseCaptionResponse(input: unknown): AsrRawSegment[] {
  if (!input) return [];
  if (typeof input === 'object' && input !== null) {
    return parseYouTubeTimedTextJson3(input as { events?: YouTubeTimedTextEvent[] });
  }
  if (typeof input !== 'string') return [];
  const trimmed = input.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { events?: YouTubeTimedTextEvent[] };
      const res = parseYouTubeTimedTextJson3(parsed);
      if (res.length > 0) return res;
    } catch {
      // fallback to XML
    }
  }
  return parseYouTubeTimedTextXml(trimmed);
}

export function planSubtitleWindowBatch(
  segments: AsrRawSegment[],
  currentTimeSec: number,
  batchWindowSec: number = 30,
  prefetchLeadSec: number = 10,
  translatedWindows: Set<number> = new Set(),
): {
  windowIndex: number;
  windowStartMs: number;
  windowEndMs: number;
  windowSegments: AsrRawSegment[];
  prefetchWindowIndex: number | null;
} {
  const windowMs = Math.max(5, batchWindowSec) * 1000;
  const leadMs = Math.max(1, prefetchLeadSec) * 1000;
  const currentMs = Math.max(0, currentTimeSec * 1000);
  const windowIndex = Math.floor(currentMs / windowMs);
  const windowStartMs = windowIndex * windowMs;
  const windowEndMs = windowStartMs + windowMs;
  const windowSegments = segments.filter(
    s => s.startMs >= windowStartMs && s.startMs < windowEndMs,
  );
  const remainingInWindowMs = windowEndMs - currentMs;
  const nextWindowIndex = windowIndex + 1;
  const shouldPrefetch =
    remainingInWindowMs <= leadMs && !translatedWindows.has(nextWindowIndex);

  return {
    windowIndex,
    windowStartMs,
    windowEndMs,
    windowSegments,
    prefetchWindowIndex: shouldPrefetch ? nextWindowIndex : null,
  };
}

/** Checks whether two parsed caption segment arrays are identical in length, timing, and text. */
export function areCaptionSegmentsEqual(
  a: readonly AsrRawSegment[],
  b: readonly AsrRawSegment[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].startMs !== b[i].startMs ||
      a[i].endMs !== b[i].endMs ||
      a[i].text !== b[i].text
    ) {
      return false;
    }
  }
  return true;
}

/** Build once per immutable sentence snapshot. On irregular tracks preserve first-on-tie order. */
export function createActiveSentenceLookup<T extends { startMs: number; endMs: number }>(
  sentences: readonly T[],
): (nowMs: number) => T | undefined {
  const disjoint = sentences.every((s, i) =>
    s.startMs < s.endMs && (i === 0 || sentences[i - 1].endMs <= s.startMs),
  );
  if (!disjoint) {
    return nowMs => sentences.reduce<T | undefined>((best, s) =>
      s.startMs <= nowMs && nowMs < s.endMs && (!best || s.startMs > best.startMs) ? s : best,
    undefined);
  }
  // Estimate from mean spacing. Only a verified hit can bypass binary search.
  const last = sentences.length - 1;
  const origin = sentences[0]?.startMs ?? 0;
  const scale = last > 0 ? last / (sentences[last].startMs - origin) : 0;
  let previous: T | undefined;
  return nowMs => {
    if (previous && previous.startMs <= nowMs && nowMs < previous.endMs) return previous;
    const guess = sentences[Math.floor((nowMs - origin) * scale)];
    if (guess && guess.startMs <= nowMs && nowMs < guess.endMs) return previous = guess;
    // Lower bound on endMs: every earlier sentence has already expired.
    let lo = 0;
    let hi = sentences.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (sentences[mid].endMs <= nowMs) lo = mid + 1;
      else hi = mid;
    }
    previous = sentences[lo];
    return previous && previous.startMs <= nowMs ? previous : undefined;
  };
}

/**
 * Finds the earliest upcoming cue start within `maxLeadMs` when no cue covers `nowMs`,
 * allowing immediate hide/swap if YouTube paints native captions slightly ahead of playback time.
 */
export function findPrepaintSnapMs(
  cues: readonly { startMs: number; endMs: number }[],
  nowMs: number,
  maxLeadMs: number = 150,
): number | null {
  let nearestStart = Infinity;
  for (const cue of cues) {
    if (cue.startMs <= nowMs && nowMs < cue.endMs) {
      return null;
    }
    if (cue.startMs > nowMs && cue.startMs <= nowMs + maxLeadMs && cue.startMs < nearestStart) {
      nearestStart = cue.startMs;
    }
  }
  return Number.isFinite(nearestStart) ? nearestStart : null;
}

export * from './subtitle-scheduler.ts';
export * from './subtitle-worker.ts';

// Display arrays are append-only within a session. A new session replaces the array.
type DisplayEntry = { startMs: number; sourceText?: string; sentenceId?: string };
const memberships = new WeakMap<readonly DisplayEntry[], {
  count: number; indexed: number; latest: number; ids: Set<string>; anonymousAt: Map<string, boolean>;
}>();

export function hasDisplayCue(cues: readonly DisplayEntry[], startMs: number, text: string, id?: string) {
  let index = memberships.get(cues);
  if (!index || index.count > cues.length) {
    index = { count: 0, indexed: 0, latest: -Infinity, ids: new Set(), anonymousAt: new Map() };
    memberships.set(cues, index);
  }
  const { ids, anonymousAt } = index;
  while (index.count < cues.length) {
    const cue = cues[index.count++];
    if (cue.sentenceId !== undefined) ids.add(cue.sentenceId);
    if (cue.startMs > index.latest) index.latest = cue.startMs;
  }
  if (id !== undefined && ids.has(id)) return true;
  if (startMs > index.latest) return false;
  while (index.indexed < cues.length) {
    const { sourceText, startMs, sentenceId } = cues[index.indexed++];
    if (sourceText === undefined) continue;
    const key = `${startMs}:${sourceText}`;
    if (sentenceId === undefined || !anonymousAt.has(key)) anonymousAt.set(key, sentenceId === undefined);
  }
  const key = `${startMs}:${text}`;
  return id === undefined ? anonymousAt.has(key) : anonymousAt.get(key) === true;
}

const displayIndexes = new WeakMap<readonly SplitCuePiece[], { sorted: SplitCuePiece[]; ends: number[] }>();

export function displayCueWindow(cues: readonly SplitCuePiece[], nowMs: number, leadMs: number) {
  let index = displayIndexes.get(cues);
  if (!index || index.sorted.length > cues.length) {
    index = { sorted: [], ends: [] };
    displayIndexes.set(cues, index);
  }
  const { sorted, ends } = index;
  let changed = sorted.length;
  for (let i = changed; i < cues.length; i++) {
    const cue = cues[i];
    if (i && sorted[i - 1].startMs > cue.startMs) changed = 0;
    sorted.push(cue);
  }
  // Stable sorting preserves arrival order for ties. Ordered appends touch only the suffix.
  if (changed === 0 && sorted.length > 1) sorted.sort((a, b) => a.startMs - b.startMs);
  // Prefix maxima stay monotone even if a long interval encloses shorter ones.
  for (let i = changed; i < sorted.length; i++) {
    ends[i] = Math.max(ends[i - 1] ?? -Infinity, sorted[i].endMs);
  }
  let lo = 0, hi = ends.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ends[mid] <= nowMs) lo = mid + 1;
    else hi = mid;
  }
  const first = sorted[lo];
  if (first && first.startMs > nowMs && first.startMs <= nowMs + leadMs) nowMs = first.startMs;
  let nextBoundaryMs = Infinity;
  let stop = lo;
  while (stop < sorted.length && sorted[stop].startMs <= nowMs) {
    const end = sorted[stop++].endMs;
    if (end > nowMs) nextBoundaryMs = Math.min(nextBoundaryMs, end);
  }
  if (stop < sorted.length) nextBoundaryMs = Math.min(nextBoundaryMs, sorted[stop].startMs);
  return { cues: sorted.slice(lo, stop), nowMs, nextBoundaryMs };
}

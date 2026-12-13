import { INLINE_MARKER } from './inline-markers.ts';
import { partitionBySize, workerCount } from '../lib/batching.ts';
import type { DisplayMode, TranslationEngineId } from '../types.ts';

export interface WebpageBatchConfig {
  webConcurrency: number;
  webBatchUnits: number;
  webBatchChars: number;
  firstBatchUnits: number;
  firstBatchChars: number;
}

export interface WebpageTranslateUnit {
  element: HTMLElement;
  sourceText: string;
  tagsMap?: Map<string, Node>;
  sourceDom?: string;
}

export interface WebpageBatch {
  units: WebpageTranslateUnit[];
  isFirstBatch: boolean;
}

// Record only DOM written by this script; a SPA may reuse the same element.
const youtubeTitles = new WeakMap<HTMLElement, { translation: HTMLElement; display: string; priority: string }>();

function restoreYouTubeTitle(el: HTMLElement): boolean {
  const state = youtubeTitles.get(el);
  if (!state) return false;
  state.translation.remove();
  // Respect any subsequent display change made by YouTube itself.
  if (el.style.getPropertyValue('display') === 'none' && el.style.getPropertyPriority('display') === 'important') {
    if (state.display) el.style.setProperty('display', state.display, state.priority);
    else el.style.removeProperty('display');
  }
  youtubeTitles.delete(el);
  el.removeAttribute('data-wuf-translated');
  renderedDom.delete(el);
  return true;
}

const renderedDom = new WeakMap<HTMLElement, string>();
const originalChildNodes = new WeakMap<HTMLElement, ChildNode[]>();

function clearElementChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  if ('firstChild' in el && typeof el.removeChild === 'function') {
    while (el.firstChild) el.removeChild(el.firstChild);
    return;
  }
  el.innerHTML = '';
}

function restoreSavedChildNodes(el: HTMLElement, fallbackText: string | null): void {
  const saved = originalChildNodes.get(el);
  if (saved && saved.length > 0) {
    clearElementChildren(el);
    for (const node of saved) {
      el.appendChild(node.cloneNode(true));
    }
    return;
  }
  if (fallbackText !== null) {
    el.textContent = fallbackText;
  }
}
function domSignature(el: HTMLElement): string {
  return `${el.innerHTML ?? ''}\n${el.textContent ?? ''}`;
}

const TRANSLATABLE_SELECTOR =
  'p, h1, h2, h3, h4, h5, h6, li, blockquote, td, th, figcaption, dt, dd, div.u-margin-s-bottom[id^="p"], div.u-margin-s-bottom > div[id^="p"], div.u-margin-s-bottom[id^="abspara"], ytd-comment-renderer #content-text, ytd-comment-view-model #content-text';

const YOUTUBE_TITLE_SELECTOR =
  'ytd-watch-metadata h1, ytd-video-primary-info-renderer h1, yt-shorts-video-title-view-model h1, ytd-reel-player-overlay-renderer h1';

const EXCLUDED_ANCESTOR_SELECTOR =
  'script, style, noscript, code, pre, textarea, input, select, button, svg, math, [contenteditable="true"], [data-wuf-ignore], .wuf-bilingual-translation, ytd-watch-flexy #secondary, ytd-watch-next-secondary-results-renderer, ytd-engagement-panel-title-header-renderer';

const INLINE_TAG_NAMES = new Set([
  'A',
  'SPAN',
  'CODE',
  'STRONG',
  'EM',
  'B',
  'I',
  'U',
  'MARK',
  'SMALL',
  'SUB',
  'SUP',
]);

export function isTranslatableElement(el: Element): el is HTMLElement {
  if (!el || typeof (el as HTMLElement).textContent !== 'string') return false;
  if (el.getAttribute('data-wuf-injected') === 'true') return false;
  // Hidden chapter menus and duplicate responsive layouts need no translation.
  if (
    !youtubeTitles.has(el as HTMLElement) &&
    typeof el.getClientRects === 'function' &&
    el.getClientRects().length === 0
  ) {
    return false;
  }
  if (el.closest?.(EXCLUDED_ANCESTOR_SELECTOR)) return false;
  // Author handles and comment metadata are not prose to translate.
  if (el.closest?.('ytd-comment-renderer, ytd-comment-view-model') && el.id !== 'content-text') return false;
  const text = (el.textContent || '').trim();
  if (!text || text.length < 2) return false;
  // Skip pure numbers or punctuation
  if (!/[\p{L}]/u.test(text)) return false;
  return true;
}

/**
 * Extracts translatable text from an element while preserving inline tags
 * (<a>, <code>, <strong>, etc.) with safe placeholders like <<<WUF_TAG_0>>>.
 */
export function extractTranslatableContent(el: HTMLElement): {
  text: string;
  tagsMap?: Map<string, Node>;
} {
  if (el.matches?.(YOUTUBE_TITLE_SELECTOR)) {
    const titleNode =
      el.querySelector('yt-formatted-string') ||
      el.querySelector('.ytAttributedStringHost');
    return { text: (titleNode?.textContent || el.textContent || '').trim() };
  }
  // YouTube attributed strings are framework-owned wrappers, not semantic inline markup.
  // Sending their placeholders to translation models can echo English or corrupt delimiters.
  if (el.id === 'content-text') return { text: (el.textContent || '').trim() };
  if (!el.children.length || Array.from(el.children).some(child => !INLINE_TAG_NAMES.has(child.tagName))) {
    return { text: (el.textContent || '').trim() };
  }

  const tagsMap = new Map<string, Node>();
  let tagCounter = 0;
  let text = '';

  for (let i = 0; i < el.childNodes.length; i++) {
    const node = el.childNodes[i];
    if (node.nodeType === 3) {
      // Text node
      text += node.textContent || '';
    } else if (node.nodeType === 1) {
      // Inline element node
      const marker = `<<<WUF_TAG_${tagCounter++}>>>`;
      tagsMap.set(marker, node.cloneNode(true));
      text += (node as Element).tagName === 'CODE'
        ? marker
        : `${marker}${node.textContent || ''}<<<WUF_END_${tagCounter - 1}>>>`;
    }
  }

  const clean = text.trim();
  if (tagsMap.size > 0 && clean) {
    return { text: clean, tagsMap };
  }
  return { text: (el.textContent || '').trim() };
}

/**
 * Replaces <<<WUF_TAG_X>>> placeholders in translated text and mounts restored
 * nodes into the target container.
 */
export function mountRestoredNodes(
  container: HTMLElement,
  translatedText: string,
  tagsMap?: Map<string, Node>,
  doc: Document = container.ownerDocument,
): void {
  if (!tagsMap || tagsMap.size === 0) {
    container.textContent = translatedText;
    return;
  }

  let cursor = 0;
  for (const match of translatedText.matchAll(INLINE_MARKER)) {
    const [part, id, inner] = match;
    if (match.index > cursor) container.appendChild(doc.createTextNode(translatedText.slice(cursor, match.index)));
    cursor = match.index + part.length;
    const original = tagsMap.get(`<<<WUF_TAG_${id}>>>`);
    if (!original || inner === undefined) {
      container.appendChild(original ? original.cloneNode(true) : doc.createTextNode(part));
      continue;
    }
    const clone = original.cloneNode(false);
    let sourceCursor: Node = original;
    let targetCursor: Node = clone;
    while (sourceCursor.nodeType === 1) {
      const meaningful = Array.from(sourceCursor.childNodes).filter((child) => {
        if (child.nodeType === 8) return false;
        if (child.nodeType === 3) return Boolean(child.textContent?.trim());
        return true;
      });
      if (meaningful.length !== 1 || meaningful[0].nodeType !== 1) break;
      const only = meaningful[0] as Element;
      if (!/^(?:STRONG|EM|B|I|U|SMALL|MARK|SPAN)$/u.test(only.tagName)) break;
      const wrapperClone = only.cloneNode(false);
      targetCursor.appendChild(wrapperClone);
      targetCursor = wrapperClone;
      sourceCursor = only;
    }
    targetCursor.textContent = inner;
    container.appendChild(clone);
  }
  if (cursor < translatedText.length) container.appendChild(doc.createTextNode(translatedText.slice(cursor)));
}

export function collectTranslatableUnits(root: ParentNode, incremental = false): WebpageTranslateUnit[] {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(TRANSLATABLE_SELECTOR));
  const units: WebpageTranslateUnit[] = [];

  for (const el of nodes) {
    const rendered = renderedDom.get(el);
    if (rendered !== undefined && rendered !== domSignature(el)) {
      restoreYouTubeTitle(el);
      el.querySelector('[data-wuf-injected="true"]')?.remove();
      el.removeAttribute('data-wuf-original');
      el.removeAttribute('data-wuf-translated');
      renderedDom.delete(el);
    }
    if (incremental && el.hasAttribute('data-wuf-translated')) continue;
    if (!isTranslatableElement(el)) continue;
    // Skip container elements that contain other translatable block children
    const nested = el.querySelector(TRANSLATABLE_SELECTOR);
    if (nested && nested !== el) continue;

    const originalAttr = el.getAttribute('data-wuf-original');
    if (originalAttr !== null) {
      // Already translated previously, keep track of original
      units.push({ element: el, sourceText: originalAttr.trim(), sourceDom: domSignature(el) });
      continue;
    }

    const { text, tagsMap } = extractTranslatableContent(el);
    if (!text) continue;
    units.push({ element: el, sourceText: text, tagsMap, sourceDom: domSignature(el) });
  }
  return units;
}

export function partitionWebpageBatches(
  units: WebpageTranslateUnit[],
  config: WebpageBatchConfig,
): WebpageBatch[] {
  return partitionBySize(units, unit => unit.sourceText.length,
    config.firstBatchUnits, config.firstBatchChars, config.webBatchUnits, config.webBatchChars,
  ).map((units, index) => ({ units, isFirstBatch: index === 0 }));
}

export function applyTranslationToElement(
  el: HTMLElement,
  sourceText: string,
  translatedText: string,
  displayMode: DisplayMode,
  doc: Document = el.ownerDocument,
  tagsMap?: Map<string, Node>,
): boolean {
  const cleanTranslation = (translatedText || '').trim();
  if (!cleanTranslation) return false;

  restoreYouTubeTitle(el);
  // YouTube holds references to the original title's custom elements. Replacing
  // their parent innerHTML breaks updates on later videos, even with WUF off.
  if (el.matches?.(YOUTUBE_TITLE_SELECTOR)) {
    const translation = doc.createElement('div');
    translation.className = 'wuf-bilingual-translation';
    translation.setAttribute('data-wuf-injected', 'true');
    translation.setAttribute('role', 'heading');
    translation.setAttribute('aria-level', '1');
    translation.textContent = cleanTranslation;
    const titleText =
      el.querySelector('yt-formatted-string') ||
      el.querySelector('.ytAttributedStringHost') ||
      el;
    const computed = doc.defaultView?.getComputedStyle(titleText);
    // Chromium can return an empty font shorthand when individual font fields
    // are present. Copy each field so the translation cannot fall back to 14px.
    for (const property of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'color'] as const) {
      translation.style[property] = computed?.[property] || 'inherit';
    }
    translation.style.margin = '0.35em 0';
    if (!el.insertAdjacentElement('afterend', translation)) return false;
    youtubeTitles.set(el, { translation,
      display: el.style.getPropertyValue('display'), priority: el.style.getPropertyPriority('display') });
    if (displayMode === 'monolingual') el.style.setProperty('display', 'none', 'important');
    el.setAttribute('data-wuf-translated', displayMode);
    renderedDom.set(el, domSignature(el));
    return true;
  }

  // Clean up any previous injection on this element first
  const existing = el.querySelector('[data-wuf-injected="true"]');
  if (existing) {
    existing.remove();
  }

  if (displayMode === 'monolingual') {
    if (!originalChildNodes.has(el)) {
      originalChildNodes.set(el, Array.from(el.childNodes).map((node) => node.cloneNode(true) as ChildNode));
    }
    if (!el.hasAttribute('data-wuf-original')) {
      el.setAttribute('data-wuf-original', el.textContent || sourceText);
    }
    el.setAttribute('data-wuf-translated', 'monolingual');
    clearElementChildren(el);
    mountRestoredNodes(el, cleanTranslation, tagsMap, doc);
    renderedDom.set(el, domSignature(el));
    return true;
  }

  // Bilingual mode: keep original and append a distinct bilingual block
  if (el.getAttribute('data-wuf-translated') === 'monolingual') {
    const orig = el.getAttribute('data-wuf-original');
    restoreSavedChildNodes(el, orig);
  }
  el.setAttribute('data-wuf-translated', 'bilingual');

  const badge = doc.createElement('div');
  badge.className = 'wuf-bilingual-translation';
  badge.setAttribute('data-wuf-injected', 'true');
  badge.style.display = 'block';
  badge.style.marginTop = '0.35em';
  badge.style.marginBottom = '0.25em';
  badge.style.padding = '4px 8px';
  badge.style.borderRadius = '4px';
  badge.style.fontSize = '0.95em';
  badge.style.lineHeight = '1.5';
  badge.style.backgroundColor = 'rgba(180, 61, 29, 0.08)';
  badge.style.color = '#242620';
  badge.style.borderLeft = '3px solid #b43d1d';
  badge.style.boxSizing = 'border-box';

  mountRestoredNodes(badge, cleanTranslation, tagsMap, doc);
  el.appendChild(badge);
  renderedDom.set(el, domSignature(el));
  return true;
}

export function restoreTranslatedDom(root: ParentNode): number {
  let restored = 0;
  const injected = Array.from(
    root.querySelectorAll<HTMLElement>('[data-wuf-injected="true"]'),
  );
  for (const node of injected) {
    node.remove();
    restored++;
  }

  const modified = Array.from(
    root.querySelectorAll<HTMLElement>('[data-wuf-translated]'),
  );
  for (const el of modified) {
    if (restoreYouTubeTitle(el)) { restored++; continue; }
    const orig = el.getAttribute('data-wuf-original');
    if (orig !== null || originalChildNodes.has(el)) {
      // Never restore the previous video title over content supplied by the site.
      if (renderedDom.get(el) === domSignature(el)) restoreSavedChildNodes(el, orig);
    }
    originalChildNodes.delete(el);
    el.removeAttribute('data-wuf-original');
    el.removeAttribute('data-wuf-translated');
    renderedDom.delete(el);
    restored++;
  }
  return restored;
}

interface DomTranslationConfig {
  engine: TranslationEngineId;
  targetLanguage: string;
  modelOverride?: string;
  displayMode: DisplayMode;
  batchConfig: WebpageBatchConfig;
}

export interface DomTranslatorOptions {
  root: ParentNode;
  doc?: Document;
  translateBatch: (texts: string[], signal: AbortSignal, config: DomTranslationConfig) => Promise<string[]>;
  getConfig: () => Promise<DomTranslationConfig>;
  onProgress?: (completed: number, total: number, active: boolean) => void;
  onStateChange?: (translated: boolean) => void;
}

export class WufDomTranslator {
  private root: ParentNode;
  private doc?: Document;
  private translateBatchFn: DomTranslatorOptions['translateBatch'];
  private getConfigFn: DomTranslatorOptions['getConfig'];
  private onStateChange?: (translated: boolean) => void;
  private onProgress?: DomTranslatorOptions['onProgress'];
  private reportProgress(): void {
    this.onProgress?.(this.completedUnits, this.totalUnits, this.translating);
  }

  private spaObserver: MutationObserver | null = null;
  private pendingIncremental = false;
  private spaDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  translating = false;
  translated = false;
  totalUnits = 0;
  completedUnits = 0;
  abortController: AbortController | null = null;

  constructor(options: DomTranslatorOptions) {
    this.root = options.root;
    this.doc = options.doc;
    this.translateBatchFn = options.translateBatch;
    this.getConfigFn = options.getConfig;
    this.onStateChange = options.onStateChange;
    this.onProgress = options.onProgress;
  }

  abortInProgressTranslation(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.stopSpaObserver();
    this.translating = false;
    this.reportProgress();
  }

  restorePage(): void {
    if (this.translating) {
      this.abortInProgressTranslation();
    }
    this.stopSpaObserver();
    restoreTranslatedDom(this.root);
    this.translated = false;
    this.totalUnits = 0;
    this.completedUnits = 0;
    this.onStateChange?.(false);
    this.reportProgress();
  }

  private stopSpaObserver(): void {
    this.pendingIncremental = false;
    if (this.spaDebounceTimer) {
      clearTimeout(this.spaDebounceTimer);
      this.spaDebounceTimer = null;
    }
    if (this.spaObserver) {
      this.spaObserver.disconnect();
      this.spaObserver = null;
    }
  }

  private startSpaObserver(): void {
    this.stopSpaObserver();
    if (typeof MutationObserver === 'undefined' || !this.root) return;

    this.spaObserver = new MutationObserver(mutations => {
      const relevant = (node: Node, attributes = false): boolean => {
        const el = node.nodeType === 1 ? node as HTMLElement : node.parentElement;
        if (!el || el.closest?.('[data-wuf-injected="true"], .wuf-bilingual-translation')) return false;
        if (!attributes && el.closest?.(TRANSLATABLE_SELECTOR)) return true;
        return node.nodeType === 1 && (Boolean(el.querySelector?.(TRANSLATABLE_SELECTOR)) || isTranslatableElement(el));
      };
      const hasAddedTranslatable = mutations.some(m => {
        if (m.type === 'attributes') return relevant(m.target, true);
        if (m.type === 'characterData') return relevant(m.target);
        return Array.from(m.addedNodes).some(node =>
          (node.nodeType === 1 || (node.nodeType === 3 && (node.textContent || '').trim().length >= 2)) &&
          relevant(node));
      });

      if (hasAddedTranslatable) {
        if (this.spaDebounceTimer) clearTimeout(this.spaDebounceTimer);
        this.spaDebounceTimer = setTimeout(() => {
          this.spaDebounceTimer = null;
          if (this.translated && !this.translating) {
            void this.translateIncremental().catch(() => undefined);
          } else if (this.translating) {
            this.pendingIncremental = true;
          }
        }, 350);
      }
    });

    try {
      this.spaObserver.observe(this.root, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['visibility', 'hidden'],
      });
    } catch {
      // Best-effort
    }
  }

  private async translateIncremental(): Promise<void> {
    if (this.translating || !this.translated) return;
    await this.handleTranslatePreset({ translateOnly: true, force: true, incremental: true });
  }

  async handleTranslatePreset(
    options: { translateOnly?: boolean; force?: boolean; incremental?: boolean } = {},
  ): Promise<void> {
    if (this.translating) {
      if (options.translateOnly && options.force) return;
      this.abortInProgressTranslation();
      return;
    }

    if (this.translated && !options.translateOnly) {
      this.restorePage();
      return;
    }

    const controller = new AbortController();
    let progressStarted = !options.incremental;
    this.abortController = controller;
    this.translating = true;
    if (!options.incremental) {
      this.completedUnits = 0;
      this.totalUnits = 0;
    }
    // Background DOM checks must not restart the completion toast's timer.
    if (progressStarted) this.reportProgress();
    try {
      const cfg = await this.getConfigFn();
      if (controller.signal.aborted) return;
      const units = collectTranslatableUnits(this.root, options.incremental);
      if (units.length === 0) {
        this.translating = false;
        if (!options.incremental && options.translateOnly && options.force) {
          this.translated = true;
          this.onStateChange?.(true);
          this.startSpaObserver();
        }
        return;
      }
      this.totalUnits = this.completedUnits + units.length;
      this.startSpaObserver();
      progressStarted = true;
      this.reportProgress();

      // Share provider work only within this config snapshot. Each DOM copy
      // keeps its own source signature and inline nodes for restoration.
      const copies = new Map<string, WebpageTranslateUnit[]>();
      for (const unit of units) {
        const group = copies.get(unit.sourceText);
        if (group) group.push(unit);
        else copies.set(unit.sourceText, [unit]);
      }
      const batches = partitionWebpageBatches(Array.from(copies.values(), group => group[0]), cfg.batchConfig);
      let cursor = 0;
      const failures: unknown[] = [];

      const runBatch = async (batch: WebpageBatch) => {
        if (controller.signal.aborted) return;
        const texts = batch.units.map(unit => unit.sourceText);
        const resolved = await this.translateBatchFn(texts, controller.signal, cfg);
        if (controller.signal.aborted) return;
        if (resolved.length !== texts.length || texts.some((_, i) => !resolved[i]?.trim())) {
          throw new Error('翻譯服務回傳空白或不完整的譯文，請重試。');
        }
        let applied = 0;
        batch.units.forEach(({ sourceText }, i) => {
          for (const unit of copies.get(sourceText)!) {
            const { element, sourceDom, tagsMap } = unit;
            if (element.isConnected === false || domSignature(element) !== sourceDom) {
              this.totalUnits--;
              continue;
            }
            if (applyTranslationToElement(element, sourceText, resolved[i], cfg.displayMode, this.doc, tagsMap)) applied++;
            else this.totalUnits--;
          }
        });
        this.completedUnits += applied;
        if (applied > 0 && !this.translated) {
          this.translated = true;
          this.onStateChange?.(true);
        }
        this.reportProgress();
      };

      // Keep the existing YouTube comment batching behavior.
      if (batches.length > 0) {
        try { await runBatch(batches[0]); } catch (error) { failures.push(error); }
        cursor = 1;
      }

      const workers = Array.from(
        { length: workerCount(cfg.batchConfig.webConcurrency, batches.length - cursor) },
        async () => {
          while (cursor < batches.length && !controller.signal.aborted) {
            const idx = cursor++;
            try { await runBatch(batches[idx]); } catch (error) { failures.push(error); }
          }
        },
      );
      await Promise.all(workers);
      if (failures.length > 0) throw failures[0];

      if (!controller.signal.aborted) {
        const nextTranslated =
          this.completedUnits > 0 || (Boolean(options.incremental) && this.translated);
        if (this.translated !== nextTranslated) {
          this.translated = nextTranslated;
          this.onStateChange?.(this.translated);
        } else if (nextTranslated) {
          this.onStateChange?.(true);
        }
      }
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      if (this.abortController === controller) {
        this.abortController = null;
        this.translating = false;
        if (progressStarted) this.reportProgress();
        if (this.pendingIncremental && !controller.signal.aborted) {
          this.pendingIncremental = false;
          void this.translateIncremental().catch(() => undefined);
        }
      }
    }
  }
}
